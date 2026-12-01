import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { RunWaitingItem, Session } from "@workbench/contracts";
import type { Api } from "../api.ts";
import type { State } from "../state.ts";
import { limitStepRowState, ROW_STATES, stepRowState } from "../row-state.ts";
import { Icon } from "../components/Icon.tsx";
import { StateMark } from "../components/StateMark.tsx";
import { Bento, BentoCell } from "../components/ui/Bento.tsx";
import { errorLine, teamApi } from "./team-api.ts";
import { botsVersion, useWaiting } from "./use-team.ts";
import { CONTINUED, causeOfLine, HOLD_CHOICES, isBudgetItem, isHoldItem, markContinued, when } from "./team-words.ts";
import "./team.css";

// 지금 (home): what the project teams wait for — 사람 (a decision; a held request answered right here) and 회신 (a
// reply; 회신 옴) — and 결과 확인 필요. Read from GET /api/bots/runs/waiting. Once the person has seen these cards they
// fold into ONE band, so the existing table is not pushed under the fold (the prototype's finding); new items unfold
// them again. The 제안 card (unit D2) goes in `before`.

const SEEN_KEY = "workbench.now.team.seen";
const keyOf = (item: RunWaitingItem) => `${item.kind}:${item.runId}:${item.stepId ?? ""}:${item.since}`;
const readSeen = (): Set<string> => { try { return new Set(JSON.parse(localStorage.getItem(SEEN_KEY) ?? "[]") as string[]); } catch { return new Set(); } };
const writeSeen = (keys: string[]) => { try { localStorage.setItem(SEEN_KEY, JSON.stringify(keys.slice(-200))); } catch { /* this view only */ } };

export function NowTeam({ api, state, onOpenSession, before }: { api: Api; state: State; onOpenSession: (session: Session) => void; before?: ReactNode }) {
  const { data, reload } = useWaiting(api, botsVersion(state.pkm));
  const items = useMemo(() => (data ? [...data.person, ...data.external, ...data.check] : []), [data]);
  const kept = (kind: RunWaitingItem["kind"], list: RunWaitingItem[]) => [...list, ...Object.values(answered).filter((entry) => entry.item.kind === kind && !list.some((item) => keyOf(item) === keyOf(entry.item))).map((entry) => entry.item)];
  const keys = useMemo(() => items.map(keyOf), [items]);
  const [unfolded, setUnfolded] = useState<boolean | null>(null);
  // An item answered here leaves the gateway's list at once; its line stays (with what was done) while 지금 is open.
  const [answered, setAnswered] = useState<Record<string, { item: RunWaitingItem; said: string }>>({});
  // What had been seen BEFORE this 지금 was opened. Read once: reading it at every render folded the cards away under
  // the person's eyes as soon as they had been shown (and hid the line of an answer just given).
  const seenAtOpen = useRef<Set<string> | null>(null);
  if (seenAtOpen.current === null) seenAtOpen.current = readSeen();
  const allSeen = keys.length > 0 && keys.every((key) => seenAtOpen.current!.has(key));
  const folded = unfolded === null ? allSeen : !unfolded;
  // Shown unfolded ON SCREEN once = seen: the next time 지금 opens, the same items wait in the band. (Home may stay
  // mounted while hidden: what was never in view is not seen.)
  const cards = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = cards.current;
    if (folded || !keys.length || !element) return;
    const mark = () => writeSeen([...new Set([...readSeen(), ...keys])]);
    if (typeof IntersectionObserver === "undefined") { mark(); return; }
    const observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) { mark(); observer.disconnect(); } });
    observer.observe(element);
    return () => observer.disconnect();
  }, [folded, keys]);
  if (!data || (!items.length && !Object.keys(answered).length)) return before ? <div className="team-now">{before}</div> : null;
  const person = kept("person", data.person), external = kept("external", data.external), check = kept("check", data.check);
  const line = (item: RunWaitingItem) => <WaitLine key={keyOf(item)} api={api} item={item} said={answered[keyOf(item)]?.said ?? null} where={`${item.member ?? "팀원"}, ${project(item)}`}
    onOpen={() => { const session = memberSession(item); if (session) onOpenSession(session); }} onActed={(said) => { setAnswered((current) => ({ ...current, [keyOf(item)]: { item, said } })); reload(); }} />;
  const memberSession = (item: RunWaitingItem) => Object.values(state.sessions).find((session) => session.workId === item.workId && session.teamMember && session.purpose === item.member && !session.archivedAt) ?? null;
  const project = (item: RunWaitingItem) => state.works[item.workId]?.title ?? "프로젝트";
  if (folded) {
    const parts = [data.person.length ? `사람 ${data.person.length}` : null, data.external.length ? `회신 ${data.external.length}` : null, data.check.length ? `결과 확인 필요 ${data.check.length}` : null].filter(Boolean);
    return (
      <div className="team-now">
        {before}
        <button type="button" className="team-now-band" aria-expanded={false} onClick={() => setUnfolded(true)}>
          <StateMark state={data.person.length || data.check.length ? ROW_STATES.attention : ROW_STATES.queued} size={15} />
          <span>프로젝트 팀이 기다리는 것: {parts.join(", ")}</span>
          <span className="team-now-band-key">펼치기<Icon name="chevronDown" size={14} /></span>
        </button>
      </div>
    );
  }
  const waitingCount = person.length + external.length;
  return (
    <div className="team-now" ref={cards}>
      {before}
      <Bento label="프로젝트 팀이 기다리는 것" max={3}>
        {waitingCount ? (
          <BentoCell span={check.length ? 2 : 3}>
            <article className="ui-card team-waiting" aria-label="기다리는 것">
              <span className="ui-card-tags"><span>기다리는 것</span><button type="button" className="text-button small team-fold" onClick={() => setUnfolded(false)}>접기</button></span>
              <div className="team-waiting-cols">
                <div>
                  <h3 className="team-col-head">사람 <span className="nav-count">{data.person.length}</span></h3>
                  {person.length ? person.map(line) : <p className="team-muted">없습니다.</p>}
                </div>
                <div>
                  <h3 className="team-col-head">회신 <span className="nav-count">{data.external.length}</span></h3>
                  {external.length ? external.map(line) : <p className="team-muted">없습니다.</p>}
                </div>
              </div>
            </article>
          </BentoCell>
        ) : null}
        {check.length ? (
          <BentoCell span={waitingCount ? 1 : 3}>
            <article className="ui-card team-check" aria-label="결과 확인 필요">
              <span className="ui-card-tags"><span>결과 확인 필요</span>{!waitingCount ? <button type="button" className="text-button small team-fold" onClick={() => setUnfolded(false)}>접기</button> : null}</span>
              {check.map(line)}
            </article>
          </BentoCell>
        ) : null}
      </Bento>
    </div>
  );
}

/** One waiting item: what, where, and the keys that settle it here (or open the member's conversation). */
function WaitLine({ api, item, where, said, onOpen, onActed }: { api: Api; item: RunWaitingItem; where: string; said: string | null; onOpen: () => void; onActed: (said: string) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [line, setLine] = useState<string | null>(null);
  const done = said;
  const calls = teamApi(api);
  const run = (key: string, work: () => Promise<unknown>, said: string) => {
    setBusy(key); setLine(null);
    void work().then(() => onActed(said), (reason) => setLine(errorLine(reason))).finally(() => setBusy(null));
  };
  const hold = item.kind === "person" && isHoldItem(item);
  const mark = item.kind === "person" && isBudgetItem(item) ? limitStepRowState(causeOfLine(item.line)) : stepRowState(item.kind === "person" ? "waiting_person" : item.kind === "external" ? "waiting_external" : "needs_check");
  return (
    <div className="team-wait-line" data-kind={item.kind} data-step={item.stepId ?? ""}>
      <span className="team-wait-what"><StateMark state={mark} size={14} /> {item.line}</span>
      <span className="team-wait-where">{where}, {when(item.since)}</span>
      {done ? <span className="team-wait-where" role="status">{done}</span> : (
        <span className="team-wait-keys">
          {!item.stepId ? (
            <button type="button" className="button small" disabled={Boolean(busy)} onClick={() => run("end", () => calls.end(item.runId), "여기까지로 마쳤습니다.")}>{busy ? "보내는 중…" : "여기까지"}</button>
          ) : isBudgetItem(item) ? (
            <>
              <button type="button" className="button small" disabled={Boolean(busy)} onClick={() => run("이어서 하기", () => calls.answerStep(item.runId, item.stepId!, { choice: "이어서 하기" }).then((answer) => { markContinued(item.stepId!); return answer; }), `${CONTINUED}.`)}>{busy === "이어서 하기" ? "보내는 중…" : "이어서 하기"}</button>
              <button type="button" className="text-button small" disabled={Boolean(busy)} onClick={() => run("여기까지", () => calls.answerStep(item.runId, item.stepId!, { choice: "여기까지" }), "여기까지로 마쳤습니다.")}>여기까지</button>
            </>
          ) : hold ? (
            <>
              {HOLD_CHOICES.slice(0, 2).map((choice) => <button key={choice} type="button" className="button small" disabled={Boolean(busy)} onClick={() => run(choice, () => calls.answerStep(item.runId, item.stepId!, { choice }), choice === "범위에 추가" ? "범위에 추가를 보냈습니다." : "이번만 허용을 골랐습니다.")}>{busy === choice ? "보내는 중…" : choice}</button>)}
              <button type="button" className="text-button small" disabled={Boolean(busy)} onClick={() => run("거절", () => calls.answerStep(item.runId, item.stepId!, { choice: "거절" }), "거절을 골랐습니다. 그 요청은 실행되지 않았습니다.")}>거절</button>
            </>
          ) : item.kind === "person" ? (
            <button type="button" className="button small" onClick={onOpen}>정하기</button>
          ) : item.kind === "external" ? (
            <button type="button" className="button small" disabled={Boolean(busy)} onClick={() => run("arrived", () => calls.arrived(item.runId, item.stepId!, ""), "회신 옴을 보냈습니다. 확인 단계가 이어집니다.")}>{busy ? "보내는 중…" : "회신 옴"}</button>
          ) : (
            <>
              <button type="button" className="button small" disabled={Boolean(busy)} onClick={() => run("check", () => calls.stepAction(item.runId, item.stepId!, "check"), "원본 확인 턴을 보냈습니다.")}>{busy ? "보내는 중…" : "원본 확인 턴"}</button>
              <button type="button" className="text-button small" onClick={onOpen}>대화 열기</button>
            </>
          )}
        </span>
      )}
      {line ? <span className="team-line" role="alert">{line}</span> : null}
    </div>
  );
}
