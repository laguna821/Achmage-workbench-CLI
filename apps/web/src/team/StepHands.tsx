import { useEffect, useState } from "react";
import {
  AGAIN_NOTE_MAX, HAND_EFFECT, HAND_LABEL, HAND_TEXT_MAX, HANDOVER_BAR, WHY_MAX, WHY_PLACEHOLDER,
  type HandInInput, type HandoverDoc, type RunView, type StepAttempt, type StepHands, type WorkflowStep,
} from "@workbench/contracts";
import type { Api } from "../api.ts";
import type { State } from "../state.ts";
import { errorLine } from "./team-api.ts";
import { botsVersion } from "./use-team.ts";
import "./hands.css";
import { usePhoneCommand } from "../phone/phone-command.ts";
import { PhoneHandover } from "../phone/PhoneHandover.tsx";

// 0.5.8 unit 53a — the person's hands on a running job, on the PC (plan § 5 B1 · B2 · B4; HC-02, HC-03). These are the
// person's initiative, never a stop: quiet keys under the run's steps (the project page's run card and a member's
// conversation), a panel only while the person is doing a step or asking for one again, and one bar in a hand-over
// document's tab. What each key does is the gateway's (bots/run-service.ts); the screens only offer what `RunView.hands`
// lists and say what happened in the gateway's own words.

const id = (value: string) => encodeURIComponent(value);
const step = (runId: string, stepId: string, tail: string) => `/api/bots/runs/${id(runId)}/steps/${id(stepId)}/${tail}`;
const opt = (why: string) => (why.trim() ? { why: why.trim() } : {});

export const handsApi = (api: Api) => ({
  takeOver: (runId: string, stepId: string, why = "") => api.request<RunView>("POST", step(runId, stepId, "take-over"), opt(why)),
  handIn: (runId: string, stepId: string, body: HandInInput) => api.request<RunView>("POST", step(runId, stepId, "hand-in"), body),
  giveBack: (runId: string, stepId: string, why = "") => api.request<RunView>("POST", step(runId, stepId, "give-back"), opt(why)),
  again: (runId: string, stepId: string, note: string, why = "") => api.request<RunView>("POST", step(runId, stepId, "again"), { note, ...opt(why) }),
  restore: (runId: string, stepId: string, attempt: number, why = "") => api.request<RunView>("POST", step(runId, stepId, "restore"), { attempt, ...opt(why) }),
  openHandover: (runId: string, stepId: string) => api.request<HandoverDoc>("GET", step(runId, stepId, "handover")),
  saveHandover: (runId: string, stepId: string, revision: number, why = "") => api.request<RunView>("POST", step(runId, stepId, "handover"), { revision, ...opt(why) }),
  choice: (runId: string, stepId: string, choice: "again" | "keep") => api.request<RunView>("POST", step(runId, stepId, "handover-choice"), { choice }),
  handoverOf: (artifactId: string) => api.request<HandoverDoc[]>("GET", `/api/bots/hands/handover?artifactId=${id(artifactId)}`),
});

/**
 * What the last hand action said, per run, kept a little while past a remount (until another key is pressed): the project page reads the team again after an
 * action (its section is drawn anew), and the person should still see what happened.
 */
const said = new Map<string, { line: string; at: number }>();
const recent = (runId: string) => { const found = said.get(runId); return found && Date.now() - found.at < 20_000 ? found.line : null; };
/** The gateway's answer to the last hand action per run (a RunView), so a screen drawn from an older read shows it at once. */
const answered = new Map<string, RunView>();
const listeners = new Set<() => void>();
const tell = () => { for (const listener of listeners) listener(); };
/** Re-draws on a hand action's answer or line, in every place that shows the run (the run card, a member's conversation). */
function useHandsStore() {
  const [, setTick] = useState(0);
  useEffect(() => { const listener = () => setTick((value) => value + 1); listeners.add(listener); return () => { listeners.delete(listener); }; }, []);
}
/** The newer of the view the screen read and the last answer of a hand action. */
const newest = (view: RunView) => { const known = answered.get(view.run.id); return known && known.run.updatedAt > view.run.updatedAt ? known : view; };

const files = (attempt: StepAttempt) => attempt.outputs.filter((output) => output.path).map((output) => output.path!).join(", ");
const whoMade = (by: "member" | "person") => (by === "person" ? "사람" : "팀원");

function WhyField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return <input className="hands-why" type="text" value={value} maxLength={WHY_MAX} placeholder={WHY_PLACEHOLDER} aria-label="왜 (선택)" onChange={(event) => onChange(event.target.value)} />;
}

/**
 * Under a run's steps: per step, the hand keys the gateway lists (이 단계는 내가 · 이 단계 다시 · 인계 문서 고치기 ·
 * 이전 결과로 되돌리기), the panel of a step the person is doing, the again / restore panels, and the B2 choice.
 */
export function RunHands({ api, view: read, steps, onOpenDocument, onActed }: {
  api: Api; view: RunView;
  /** Only these steps (a member's conversation); absent: the whole run. */
  steps?: Set<string>;
  onOpenDocument: (artifactId: string) => void;
  onActed: () => void;
}) {
  const calls = handsApi(api);
  useHandsStore();
  const view = newest(read);
  const [open, setOpen] = useState<{ stepId: string; kind: "again" | "restore" } | null>(null);
  // 0.5.8 54c: on a paired phone the same keys (the gateway's functions, the place 휴대폰) when its level is 전부; the
  // hand-over is corrected in the phone's own Markdown sheet (no document tab there).
  const command = usePhoneCommand(api);
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const run = view.run;
  const line = recent(run.id);
  const setLine = (next: string | null) => { if (next) said.set(run.id, { line: next, at: Date.now() }); else said.delete(run.id); tell(); };
  const shown = command.may("decide") ? (view.hands ?? []).filter((entry) => (!steps || steps.has(entry.stepId)) && (entry.actions.length || entry.stale)) : [];
  if (!shown.length && !line) return null;
  const act = (key: string, work: () => Promise<unknown>, said?: string) => {
    setBusy(key); setLine(null);
    void work().then((answer) => {
      // The answer is the run as it is now: shown here (and wherever the run is shown) before any read again.
      if (answer && typeof answer === "object" && "run" in (answer as RunView) && (answer as RunView).run?.id === run.id) answered.set(run.id, answer as RunView);
      setOpen(null); if (said) setLine(said); else tell(); onActed();
    }, (reason) => setLine(errorLine(reason))).finally(() => setBusy(null));
  };
  const stepOf = (stepId: string) => run.steps.find((entry) => entry.id === stepId)!;
  return (
    <div className="hands" data-hands={run.id} aria-label="내가 손대기">
      {shown.map((hands) => {
        const target = stepOf(hands.stepId);
        const name = `${target.seq}단계 「${target.role ?? "팀원"}」`;
        const keys = hands.actions.filter((action) => action === "take_over" || action === "again" || action === "edit_handover" || action === "restore");
        return (
          <div key={hands.stepId} className="hands-step" data-hands-step={hands.stepId} data-hands-state={target.state}>
            {keys.length ? (
              <span className="hands-keys">
                <span className="hands-name">{name}</span>
                {keys.map((action) => (
                  <button key={action} type="button" className="text-button small" data-hand={action} title={HAND_EFFECT[action]} disabled={Boolean(busy)}
                    aria-expanded={action === "again" || action === "restore" ? open?.stepId === hands.stepId && open.kind === action : undefined}
                    onClick={() => {
                      if (action === "take_over") act(`take:${hands.stepId}`, () => calls.takeOver(run.id, hands.stepId));
                      else if (action === "edit_handover" && command.phone) { setLine(null); setEditing(hands.stepId); }
                      else if (action === "edit_handover") act(`edit:${hands.stepId}`, () => calls.openHandover(run.id, hands.stepId).then((doc) => { if (doc.artifactId) onOpenDocument(doc.artifactId); }),
                        "인계 문서를 탭에서 열었습니다. 고쳐 저장한 뒤 그 탭의 「고친 판을 넘기기」를 누르면 다음 단계가 고친 판을 받습니다.");
                      else { setLine(null); setOpen((now) => (now?.stepId === hands.stepId && now.kind === action ? null : { stepId: hands.stepId, kind: action })); }
                    }}>
                    {busy === `take:${hands.stepId}` ? "넘겨받는 중…" : HAND_LABEL[action]}
                  </button>
                ))}
              </span>
            ) : null}
            {target.state === "taken_over" ? <TakenPanel api={api} view={view} target={target} hands={hands} busy={busy} onOpenDocument={onOpenDocument} act={act} phone={command.phone} /> : null}
            {editing === hands.stepId ? <PhoneHandover api={api} runId={run.id} stepId={hands.stepId} name={name} onClose={() => setEditing(null)}
              onDone={(answer, said) => { answered.set(run.id, answer); setEditing(null); setLine(said); onActed(); }} /> : null}
            {open?.stepId === hands.stepId && open.kind === "again" ? <AgainPanel name={name} busy={busy} onSend={(note, why) => act(`again:${hands.stepId}`, () => calls.again(run.id, hands.stepId, note, why))} /> : null}
            {open?.stepId === hands.stepId && open.kind === "restore" ? <RestorePanel hands={hands} busy={busy} onPick={(attempt, why) => act(`restore:${hands.stepId}`, () => calls.restore(run.id, hands.stepId, attempt, why))} /> : null}
            {hands.stale ? (
              <p className="hands-stale" data-hands-stale="" role="status">
                {`${name}는 앞 판(${hands.stale.from ?? "?"}판)의 인계 문서로 이미 시작했습니다. 인계 문서는 ${hands.stale.to}판으로 고쳤습니다.`}
                <span className="team-keys">
                  <button type="button" className="button small" data-hand="handover_again" title={HAND_EFFECT.handover_again} disabled={Boolean(busy)} onClick={() => act(`stale:${hands.stepId}`, () => calls.choice(run.id, hands.stepId, "again"))}>{HAND_LABEL.handover_again}</button>
                  <button type="button" className="text-button small" data-hand="handover_keep" title={HAND_EFFECT.handover_keep} disabled={Boolean(busy)} onClick={() => act(`stale:${hands.stepId}`, () => calls.choice(run.id, hands.stepId, "keep"))}>{HAND_LABEL.handover_keep}</button>
                </span>
              </p>
            ) : null}
          </div>
        );
      })}
      {line ? <p className="hands-line" role="status" data-hands-line="">{line}</p> : null}
    </div>
  );
}

/** The step the person is doing: start from the member's draft (or nothing), put in the result, or give it back. */
function TakenPanel({ api, view, target, hands, busy, onOpenDocument, act, phone = false }: {
  api: Api; view: RunView; target: WorkflowStep; hands: StepHands; busy: string | null; onOpenDocument: (artifactId: string) => void;
  act: (key: string, work: () => Promise<unknown>, said?: string) => void;
  /** 0.5.8 54c: a paired phone — a file from the phone goes into the project first (불러오기), then in as the result. */
  phone?: boolean;
}) {
  const calls = handsApi(api);
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [why, setWhy] = useState("");
  const [note, setNote] = useState("");
  const draft = target.takenOver?.draft ?? [];
  const work = target.kind === "work";
  const handover = draft.find((output) => output.handover)?.path ?? null;
  return (
    <div className="hands-panel" data-hands-taken={target.id}>
      <p className="hands-head"><strong>내가 하는 중</strong> · {draft.length ? "팀원의 초안에서 시작합니다(팀원의 것은 이전 시도로 남아 있습니다):" : "팀원이 만든 것이 없어 빈 데서 시작합니다."}</p>
      {draft.length ? (
        <ul className="hands-files">
          {draft.map((output) => (
            <li key={output.path}>{output.artifactId ? <button type="button" className="link small" data-hand-draft="" onClick={() => onOpenDocument(output.artifactId!)}>{output.path}</button> : <span>{output.path}</span>}{output.handover ? <span className="team-muted"> · 인계 문서</span> : null}</li>
          ))}
        </ul>
      ) : null}
      {work ? (
        <textarea className="hands-text" value={text} maxLength={HAND_TEXT_MAX} rows={4} aria-label="내 결과"
          placeholder={handover ? `내 결과를 적으면 이 단계의 인계 문서가 됩니다. 초안(${handover})을 탭에서 고쳤으면 비워 두고 「결과 넣기」를 누르세요.` : "내 결과를 적으면 이 단계의 인계 문서가 됩니다."}
          onChange={(event) => setText(event.target.value)} />
      ) : (
        <input className="hands-note" type="text" value={note} maxLength={600} placeholder="다시 작업이면 고칠 점 한 줄" aria-label="검토 의견" onChange={(event) => setNote(event.target.value)} />
      )}
      {work && phone ? (
        <label className="hands-file phone-hand-file">
          <span>휴대폰의 파일로 넣기(선택)</span>
          <input type="file" data-hand-file="" aria-label="결과 파일 고르기" onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
          {file ? <span className="team-muted">{file.name} — 「결과 넣기」를 누르면 프로젝트 폴더에 들어가고 이 단계의 결과가 됩니다.</span> : null}
        </label>
      ) : null}
      <WhyField value={why} onChange={setWhy} />
      <span className="team-keys">
        {work ? (
          <button type="button" className="button small" data-hand="hand_in" title={HAND_EFFECT.hand_in} disabled={Boolean(busy) || (!text.trim() && !draft.length && !file)}
            onClick={() => act(`in:${target.id}`, async () => {
              // A file from the phone: copied into the project's folder (the 0.5.6 불러오기, ≤ 25 MB), then named as a result.
              const outputs = file ? (await api.importUpload(view.run.workId, file)).files.map((entry) => entry.path) : [];
              // A Markdown file without text is the step's hand-over (as the messenger's 「내가」 + a .md file).
              const handover = !text.trim() && file && /\.md$/i.test(file.name) ? outputs.shift() ?? null : null;
              return calls.handIn(view.run.id, target.id, { ...(text.trim() ? { text } : {}), ...(outputs.length ? { outputs } : {}), ...(handover ? { handover } : {}), ...(why.trim() ? { why: why.trim() } : {}) });
            }, "넣었습니다. 다음 단계가 내 결과를 받습니다.")}>
            {busy === `in:${target.id}` ? "넣는 중…" : HAND_LABEL.hand_in}
          </button>
        ) : (
          <>
            <button type="button" className="button small" data-hand="hand_in" data-verdict="pass" disabled={Boolean(busy)} onClick={() => act(`in:${target.id}`, () => calls.handIn(view.run.id, target.id, { verdict: "pass", ...(note.trim() ? { note } : {}), ...(why.trim() ? { why: why.trim() } : {}) }))}>통과</button>
            <button type="button" className="text-button small" data-hand="hand_in" data-verdict="rework" disabled={Boolean(busy) || !note.trim()} onClick={() => act(`in:${target.id}`, () => calls.handIn(view.run.id, target.id, { verdict: "rework", note, ...(why.trim() ? { why: why.trim() } : {}) }))}>다시 작업</button>
          </>
        )}
        <button type="button" className="text-button small" data-hand="give_back" title={HAND_EFFECT.give_back} disabled={Boolean(busy)} onClick={() => act(`back:${target.id}`, () => calls.giveBack(view.run.id, target.id, why))}>{HAND_LABEL.give_back}</button>
      </span>
      <p className="team-muted hands-effect">{HAND_EFFECT.hand_in}</p>
      {hands.attempts.length ? <p className="team-muted">이전 시도: {hands.attempts.map((attempt) => `시도 ${attempt.attempt}(${whoMade(attempt.by)})`).join(", ")}</p> : null}
    </div>
  );
}

function AgainPanel({ name, busy, onSend }: { name: string; busy: string | null; onSend: (note: string, why: string) => void }) {
  const [note, setNote] = useState("");
  const [why, setWhy] = useState("");
  return (
    <div className="hands-panel" data-hands-again="">
      <input className="hands-note" type="text" value={note} maxLength={AGAIN_NOTE_MAX} placeholder={`${name}에 붙일 한 문장 (예: 표 대신 항목별 목록으로)`} aria-label="이 단계에 붙일 한 문장" onChange={(event) => setNote(event.target.value)} />
      <WhyField value={why} onChange={setWhy} />
      <span className="team-keys">
        <button type="button" className="button small" data-hand="again-send" disabled={Boolean(busy) || !note.trim()} onClick={() => onSend(note.trim(), why)}>{busy?.startsWith("again:") ? "보내는 중…" : HAND_LABEL.again}</button>
      </span>
      <p className="team-muted hands-effect">{HAND_EFFECT.again}</p>
    </div>
  );
}

function RestorePanel({ hands, busy, onPick }: { hands: StepHands; busy: string | null; onPick: (attempt: number, why: string) => void }) {
  const [why, setWhy] = useState("");
  const choices = hands.attempts.filter((attempt) => attempt.outputs.some((output) => output.path && output.sha256));
  return (
    <div className="hands-panel" data-hands-restore="">
      <ul className="hands-files">
        {choices.map((attempt) => (
          <li key={attempt.attempt}>
            <span>{`시도 ${attempt.attempt} · ${whoMade(attempt.by)}가 만듦 · ${files(attempt)}`}</span>
            <button type="button" className="text-button small" data-hand-restore={attempt.attempt} disabled={Boolean(busy)} onClick={() => onPick(attempt.attempt, why)}>이 결과로 되돌리기</button>
          </li>
        ))}
      </ul>
      <WhyField value={why} onChange={setWhy} />
      <p className="team-muted hands-effect">{HAND_EFFECT.restore}</p>
    </div>
  );
}

/**
 * B2 in a document's tab: when the open document is a live run's hand-over, one bar. Saved past the revision the next step
 * reads → 「고친 판을 넘기기」 (bound to the revision on screen); otherwise one quiet line saying what this document is.
 */
export function HandoverBar({ api, state, artifactId, revision }: { api: Api; state: State; artifactId: string; revision: number }) {
  const [docs, setDocs] = useState<HandoverDoc[]>([]);
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  const version = botsVersion(state.pkm);
  useEffect(() => {
    let live = true;
    handsApi(api).handoverOf(artifactId).then((found) => { if (live) setDocs(found); }, () => { if (live) setDocs([]); });
    return () => { live = false; };
  }, [api, artifactId, revision, version]);
  const doc = docs[0];
  if (!doc || !doc.next) return line ? <p className="hands-bar" role="status" data-handover-bar="done">{line}</p> : null;
  const next = `${doc.next.seq}단계 「${doc.next.role}」`;
  const corrected = doc.revision !== null && revision > doc.revision;
  if (!corrected) {
    return <p className="hands-bar quiet" role="note" data-handover-bar="quiet">{line ?? `이 문서는 ${next}가 받을 인계 문서입니다(${doc.revision ?? "?"}판). 고쳐 저장하면 여기서 넘깁니다.`}</p>;
  }
  return (
    <div className="hands-bar" role="region" aria-label="인계 문서 넘기기" data-handover-bar="corrected">
      <span>{`${doc.seq}단계 「${doc.role}」의 인계 문서를 고쳤습니다(${doc.revision}판 → ${revision}판). ${next}가 이 판을 받게 하려면 넘기세요.`}{doc.next.started ? " 그 단계는 앞 판으로 이미 시작해서, 넘기면 「고친 판으로 이 단계 다시」와 「그대로 두기」 중 하나를 고릅니다." : ""}</span>
      <WhyField value={why} onChange={setWhy} />
      <button type="button" className="button small" data-hand="handover-save" disabled={busy}
        onClick={() => { setBusy(true); setLine(null); void handsApi(api).saveHandover(doc.runId, doc.stepId, revision, why).then(() => { setLine(`넘겼습니다: ${next}가 ${revision}판을 받습니다.${doc.next?.started ? " 그 단계에서 「고친 판으로 이 단계 다시」 또는 「그대로 두기」를 골라 주세요." : ""}`); setDocs([]); }, (reason) => setLine(errorLine(reason))).finally(() => setBusy(false)); }}>
        {busy ? "넘기는 중…" : HANDOVER_BAR}
      </button>
      {line ? <span className="team-line">{line}</span> : null}
    </div>
  );
}
