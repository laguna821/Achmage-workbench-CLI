import { useState } from "react";
import { withParticle } from "@workbench/contracts";
import type { PermissionRequest, RunView, Session, WorkflowRun, WorkflowStep } from "@workbench/contracts";
import type { Api } from "../api.ts";
import type { State } from "../state.ts";
import { heldStepRowState, stepRowState } from "../row-state.ts";
import { Icon } from "../components/Icon.tsx";
import { StateWord } from "../components/StateMark.tsx";
import { errorLine, teamApi, type HoldOutcome } from "./team-api.ts";
import { botsVersion, useWorkTeam } from "./use-team.ts";
import { BUDGET_CHOICES, CONTINUE_LINE, CONTINUED, grantAdded, HOLD_CHOICES, LIMIT_HEADING, markContinued, requestWords, untilWords, when, type LimitCause } from "./team-words.ts";
import "./team.css";

// The cards a team member's conversation shows for its step (the entry anatomy, work-entry.css): a request the
// broker held outside the 허락 범위 (이번만 허용 / 범위에 추가 / 거절), a question for the person, a wait for a reply
// (회신 옴), and a result nobody knows (원본 확인 턴 / 다시 실행 / 건너뛰기). Each answer goes to the run's route; the
// card then reads the run again. Nothing here says more than the record: held = "실행하지 않았습니다".

type Acted = (view: RunView | null) => void;

/** What 범위에 추가 did, as far as the answer tells it. */
function holdResult(outcome: HoldOutcome | null | undefined): string[] {
  if (!outcome || (!outcome.added && !outcome.notAdded)) return ["범위에 추가를 보냈습니다. 무엇이 더해졌는지는 이 화면이 아직 받지 못했습니다. 프로젝트 화면의 허락 범위에서 확인해 주세요."];
  const lines: string[] = [];
  if (outcome.added?.length) lines.push(`범위에 더한 것: ${outcome.added.map((request) => requestWords(request).target).join(", ")}`);
  for (const entry of outcome.notAdded ?? []) lines.push(`더하지 못한 것: ${requestWords(entry.request).target} (${entry.why})`);
  if (!lines.length) lines.push("더한 것이 없습니다.");
  return lines;
}

/**
 * What 「범위에 추가」 put in, read from the grant: the answer route carries the run only, so the card compares the grant's
 * newest revision (made after the card was asked) with the one before it.
 */
async function addedFromGrant(api: Api, grantId: string, askedAt: number): Promise<string[]> {
  try {
    const { revisions } = await teamApi(api).grant(grantId);
    const last = revisions.at(-1), before = revisions.at(-2);
    if (!last || !before || last.at < askedAt) return ["범위에 더한 것이 없습니다. 이 요청은 범위에 넣을 수 없는 종류입니다(이유는 허락 범위 기록에 남습니다)."];
    const lines = grantAdded(before.draft, last.draft);
    return lines.length ? [`허락 범위 ${last.revision}판에 더했습니다.`, ...lines] : [`허락 범위가 ${last.revision}판이 되었습니다.`];
  } catch {
    return holdResult(null);
  }
}

/** The rule that stopped it; when the gateway hands over only the engine's own prompt, the plain rule instead. */
const ruleLine = (message: string, request: PermissionRequest) => (message && message !== request.title && !/[?？]$/.test(message.trim()) ? message : `이 허락 범위에 없는 ${requestWords({ ...request, title: "" }).what}입니다.`);

export function HeldCard({ api, run, step, compact = false, onActed }: { api: Api; run: WorkflowRun; step: WorkflowStep; compact?: boolean; onActed: Acted }) {
  const waiting = step.waiting?.kind === "person" ? step.waiting : null;
  const hold = waiting?.hold ?? null;
  const [busy, setBusy] = useState<string | null>(null);
  const [said, setSaid] = useState<string[] | null>(null);
  const [line, setLine] = useState<string | null>(null);
  if (!waiting || !hold) return null;
  const { what, target } = requestWords(hold.request);
  const answer = (choice: (typeof HOLD_CHOICES)[number]) => {
    setBusy(choice); setLine(null);
    void teamApi(api).answerStep(run.id, step.id, { choice }).then(
      async (view) => { setSaid(choice === "범위에 추가" ? (view.hold ? holdResult(view.hold) : await addedFromGrant(api, hold.grantId, waiting.askedAt)) : [choice === "거절" ? "거절을 골랐습니다. 그 요청은 실행되지 않았습니다." : "이번만 허용을 골랐습니다."]); onActed(view); },
      (reason) => setLine(errorLine(reason)),
    ).finally(() => setBusy(null));
  };
  const keys = (
    <>
      <button type="button" className={compact ? "button small" : "button"} disabled={Boolean(busy)} onClick={() => answer("범위에 추가")}>{busy === "범위에 추가" ? "보내는 중…" : "범위에 추가"}</button>
      <button type="button" className={compact ? "button small" : "button primary"} disabled={Boolean(busy)} onClick={() => answer("이번만 허용")}>{busy === "이번만 허용" ? "보내는 중…" : "이번만 허용"}</button>
    </>
  );
  if (compact) {
    return (
      <div className="team-wait-line" data-step={step.id}>
        <span className="team-wait-what"><Icon name="shield" size={14} /> 허락 범위 밖 요청: {what}</span>
        <span className="team-wait-where">{step.role ?? "팀원"}, 대상 {target}</span>
        {said ? <span className="team-wait-where" role="status">{said.join(" ")}</span> : (
          <span className="team-wait-keys">{keys}<button type="button" className="text-button small" disabled={Boolean(busy)} onClick={() => answer("거절")}>거절</button></span>
        )}
        {line ? <span className="team-line" role="alert">{line}</span> : null}
      </div>
    );
  }
  return (
    <article className="entry team-card" data-kind="approval" data-state={said ? "settled" : "waiting"} aria-label="허락 범위 밖 요청" data-step={step.id}>
      <div className="entry-head">
        <Icon name="shield" size={15} />
        <span className="entry-who">허락 범위 밖 요청</span>
        {said ? null : <StateWord state={stepRowState(step.state)} className="entry-state" />}
        <time className="entry-when">{when(waiting.askedAt)}</time>
      </div>
      <p className="entry-question">{what}</p>
      <dl className="entry-cells">
        <div className="entry-cell wide"><dt>대상</dt><dd>{target}</dd></div>
        {hold.request.detail && hold.request.detail !== target ? <div className="entry-cell wide"><dt>왜</dt><dd>{hold.request.detail}</dd></div> : null}
        <div className="entry-cell wide"><dt>막은 규칙</dt><dd>{ruleLine(hold.message, hold.request)}</dd></div>
      </dl>
      {said ? (
        <div className="entry-body team-said" role="status">{said.map((entry) => <p key={entry}>{entry}</p>)}</div>
      ) : (
        <>
          <p className="entry-body team-muted">실행하지 않았습니다. 정해 주실 때까지 이 단계만 멈춰 있고, 다른 팀원은 계속 일합니다.</p>
          <div className="entry-keys">
            <span className="entry-aside"><button type="button" className="text-button" disabled={Boolean(busy)} onClick={() => answer("거절")}>{busy === "거절" ? "보내는 중…" : "거절"}</button></span>
            <div className="approval-decisions">{keys}</div>
          </div>
        </>
      )}
      {line ? <p className="entry-body team-line" role="alert">{line}</p> : null}
    </article>
  );
}

export function QuestionCard({ api, run, step, onActed }: { api: Api; run: WorkflowRun; step: WorkflowStep; onActed: Acted }) {
  const waiting = step.waiting?.kind === "person" ? step.waiting : null;
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  if (!waiting || waiting.hold || waiting.budget) return null;
  const send = (input: { choice: string } | { answer: string }) => {
    setBusy(true); setLine(null);
    void teamApi(api).answerStep(run.id, step.id, input).then(onActed, (reason) => setLine(errorLine(reason))).finally(() => setBusy(false));
  };
  return (
    <article className="entry team-card" data-kind="approval" data-state="waiting" aria-label="정할 것" data-step={step.id}>
      <div className="entry-head">
        <Icon name="help" size={15} />
        <span className="entry-who">{withParticle(step.role ?? "팀원", "이/가")} 묻습니다</span>
        <StateWord state={stepRowState(step.state)} className="entry-state" />
        <time className="entry-when">{when(waiting.askedAt)}</time>
      </div>
      <p className="entry-question">{waiting.question}</p>
      {waiting.choices?.length ? (
        <div className="entry-body team-choice-keys">{waiting.choices.map((choice) => <button key={choice} type="button" className="button small" disabled={busy} onClick={() => send({ choice })}>{choice}</button>)}</div>
      ) : null}
      <form className="entry-body team-answer" onSubmit={(event) => { event.preventDefault(); if (text.trim()) send({ answer: text.trim() }); }}>
        <textarea className="team-answer-field" rows={2} value={text} aria-label="답" placeholder="답을 적어 주세요" onChange={(event) => setText(event.target.value)} disabled={busy} />
        <div className="entry-keys"><span className="entry-aside" /><div className="approval-decisions"><button type="submit" className="button primary" disabled={busy || !text.trim()}>{busy ? "보내는 중…" : "답하기"}</button></div></div>
      </form>
      {line ? <p className="entry-body team-line" role="alert">{line}</p> : null}
    </article>
  );
}

/** The grant's limit refused a step's request (nothing was sent): the limit in the gateway's words, 이어서 하기 / 여기까지. */
export function BudgetCard({ api, run, step, onActed }: { api: Api; run: WorkflowRun; step: WorkflowStep; onActed: Acted }) {
  const waiting = step.waiting?.kind === "person" ? step.waiting : null;
  const [busy, setBusy] = useState<string | null>(null);
  const [line, setLine] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  if (sent) return <article className="entry team-card" data-kind="approval" data-state="settled" data-step={step.id} aria-label="한도를 넘겨 보냄"><p className="entry-body" role="status" data-continued="">{CONTINUED}. 허락 범위는 그대로이고, 다음 요청은 다시 한도를 봅니다.</p></article>;
  if (!waiting?.budget) return null;
  // 0.5.7 F1: the heading by what held it — the grant's limit, the engine's usage (it goes on by itself at `until`), a repeat.
  const cause: LimitCause = waiting.budget.cause ?? "budget";
  const until = cause === "usage" ? untilWords(waiting.budget.until) : null;
  const answer = (choice: (typeof BUDGET_CHOICES)[number]) => {
    setBusy(choice); setLine(null);
    void teamApi(api).answerStep(run.id, step.id, { choice }).then((answer) => { if (choice === "이어서 하기") { markContinued(step.id); setSent(true); } onActed(answer); }, (reason) => setLine(errorLine(reason))).finally(() => setBusy(null));
  };
  return (
    <article className="entry team-card" data-kind="approval" data-state="waiting" aria-label={LIMIT_HEADING[cause]} data-limit-cause={cause} data-step={step.id}>
      <div className="entry-head">
        <Icon name="clock" size={15} />
        <span className="entry-who">{LIMIT_HEADING[cause]}{cause === "repeat" ? "이 걸렸습니다" : "에 걸렸습니다"}</span>
        <StateWord state={heldStepRowState(step)} className="entry-state" />
        <time className="entry-when">{when(waiting.askedAt)}</time>
      </div>
      <p className="entry-question">{waiting.budget.line}</p>
      {until ? <p className="entry-body" data-limit-until="">{until}. 그때 저절로 이어집니다.</p> : null}
      <p className="entry-body team-muted">{step.seq}단계 요청을 보내지 않았습니다. {CONTINUE_LINE}</p>
      <div className="entry-keys">
        <span className="entry-aside"><button type="button" className="text-button" disabled={Boolean(busy)} onClick={() => answer("여기까지")}>{busy === "여기까지" ? "보내는 중…" : "여기까지"}</button></span>
        <div className="approval-decisions"><button type="button" className="button primary" disabled={Boolean(busy)} onClick={() => answer("이어서 하기")}>{busy === "이어서 하기" ? "보내는 중…" : "이어서 하기"}</button></div>
      </div>
      {line ? <p className="entry-body team-line" role="alert">{line}</p> : null}
    </article>
  );
}

export function ReplyCard({ api, run, step, compact = false, onActed }: { api: Api; run: WorkflowRun; step: WorkflowStep; compact?: boolean; onActed: Acted }) {
  const waiting = step.waiting?.kind === "external" ? step.waiting : null;
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  if (!waiting) return null;
  const arrived = () => {
    setBusy(true); setLine(null);
    void teamApi(api).arrived(run.id, step.id, note).then(onActed, (reason) => setLine(errorLine(reason))).finally(() => setBusy(false));
  };
  const key = <button type="button" className={compact ? "button small" : "button"} disabled={busy} onClick={arrived}>{busy ? "보내는 중…" : "회신 옴"}</button>;
  if (compact) {
    return (
      <div className="team-wait-line" data-step={step.id}>
        <span className="team-wait-what"><Icon name="clock" size={14} /> {waiting.for}</span>
        <span className="team-wait-where">{step.role ?? "팀원"}{waiting.until ? `, ${when(waiting.until)}까지 조용히 기다림` : ", 조용히 기다림"}</span>
        <span className="team-wait-keys">{key}</span>
        {line ? <span className="team-line" role="alert">{line}</span> : null}
      </div>
    );
  }
  return (
    <article className="entry team-card" data-kind="handoff" data-state="queued" aria-label="회신 기다림" data-step={step.id}>
      <div className="entry-head">
        <Icon name="clock" size={15} />
        <span className="entry-who">회신을 기다립니다</span>
        <StateWord state={stepRowState(step.state)} className="entry-state" />
        <time className="entry-when">{when(waiting.since)}</time>
      </div>
      <dl className="entry-cells">
        <div className="entry-cell wide"><dt>기다리는 것</dt><dd>{waiting.for}</dd></div>
        {waiting.until ? <div className="entry-cell"><dt>언제까지</dt><dd>{when(waiting.until)}</dd></div> : null}
      </dl>
      <div className="entry-body">
        <input className="team-note-field" value={note} placeholder="온 회신에 대해 적을 말 (없어도 됩니다)" aria-label="회신 메모" onChange={(event) => setNote(event.target.value)} disabled={busy} />
      </div>
      <div className="entry-keys"><span className="entry-aside team-muted">회신이 오면 눌러 주세요. 다음 확인 단계가 이어집니다.</span><div className="approval-decisions">{key}</div></div>
      {line ? <p className="entry-body team-line" role="alert">{line}</p> : null}
    </article>
  );
}

export function CheckCard({ api, run, step, onActed }: { api: Api; run: WorkflowRun; step: WorkflowStep; onActed: Acted }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [line, setLine] = useState<string | null>(null);
  if (step.state !== "needs_check") return null;
  const act = (action: "check" | "retry" | "skip") => {
    setBusy(action); setLine(null);
    void teamApi(api).stepAction(run.id, step.id, action).then(onActed, (reason) => setLine(errorLine(reason))).finally(() => setBusy(null));
  };
  const checking = Boolean(step.checking);
  return (
    <article className="entry team-card" data-kind="approval" data-state="waiting" aria-label="결과 확인 필요" data-step={step.id}>
      <div className="entry-head">
        <Icon name="alert" size={15} />
        <span className="entry-who">결과를 모릅니다</span>
        <StateWord state={stepRowState(step.state)} className="entry-state" />
      </div>
      <p className="entry-body">{step.problem ?? "보낸 요청의 결과를 알 수 없습니다. 다시 보내지 않고 멈춰 두었습니다."}</p>
      <div className="entry-keys">
        <span className="entry-aside"><button type="button" className="text-button" disabled={Boolean(busy)} onClick={() => act("skip")}>건너뛰기</button></span>
        <div className="approval-decisions">
          <button type="button" className="button" disabled={Boolean(busy)} onClick={() => act("retry")}>{busy === "retry" ? "보내는 중…" : "다시 실행"}</button>
          <button type="button" className="button primary" disabled={Boolean(busy) || checking} onClick={() => act("check")}>{checking ? "확인하는 중" : busy === "check" ? "보내는 중…" : "원본 확인 턴"}</button>
        </div>
      </div>
      {line ? <p className="entry-body team-line" role="alert">{line}</p> : null}
    </article>
  );
}

/**
 * The cards a member's conversation shows for its own step, read from the run (at the end of its transcript). A card the
 * person just answered stays (settled, with what the answer did) until the conversation is left: the run moves on at
 * once, and what 범위에 추가 added must still be readable.
 */
export function MemberCards({ api, state, session }: { api: Api; state: State; session: Session }) {
  const { data, reload } = useWorkTeam(api, session.teamMember ? session.workId : null, botsVersion(state.pkm));
  const [kept, setKept] = useState<Record<string, WorkflowStep>>({});
  const run = data?.run?.run;
  if (!session.teamMember || !run) return null;
  const mine = run.steps.filter((step) => step.sessionId === session.id || step.memberId === session.teamMember!.memberId);
  const keep = (step: WorkflowStep) => () => { setKept((current) => ({ ...current, [step.id]: step })); reload(); };
  const shown = mine.map((step) => (step.state === "waiting_person" || step.state === "waiting_external" || step.state === "needs_check" ? step : kept[step.id] ?? null)).filter((step): step is WorkflowStep => step !== null);
  return (
    <div className="team-member-cards">
      {shown.map((step) => {
        const acted = keep(step);
        // A new wait on the same step (held again) is a new card, never the settled one.
        const key = `${step.id}:${step.waiting?.kind === "person" ? step.waiting.askedAt : step.waiting?.kind === "external" ? step.waiting.since : step.state}`;
        if (step.state === "waiting_person") return step.waiting?.kind === "person" && step.waiting.hold
          ? <HeldCard key={key} api={api} run={run} step={step} onActed={acted} />
          : step.waiting?.kind === "person" && step.waiting.budget ? <BudgetCard key={key} api={api} run={run} step={step} onActed={acted} />
          : <QuestionCard key={key} api={api} run={run} step={step} onActed={acted} />;
        if (step.state === "waiting_external") return <ReplyCard key={key} api={api} run={run} step={step} onActed={acted} />;
        if (step.state === "needs_check") return <CheckCard key={key} api={api} run={run} step={step} onActed={acted} />;
        return null;
      })}
    </div>
  );
}
