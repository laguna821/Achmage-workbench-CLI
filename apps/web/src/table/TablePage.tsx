import { useEffect, useState } from "react";
import { PROVIDER_LABEL, TABLE_STANCE_LABEL, TABLE_STANCE_LINE, TABLE_WORDS, type Session, type TableSeat, type TableTurn, type TableView } from "@workbench/contracts";
import type { Api } from "../api.ts";
import type { State } from "../state.ts";
import { Icon } from "../components/Icon.tsx";
import { SectionLabel } from "../components/ui/SectionLabel.tsx";
import { when } from "../team/team-words.ts";
import { messageOf } from "../talk/talk-api.ts";
import { talkVersion, useTalkRead } from "../talk/use-talk.ts";
import { tableApi } from "./table-api.ts";
import "./table.css";

// 원탁 as one page (0.5.8 54a, plan D3 · C3, HC-10). The person sits at the head: the seats with their stance and engine,
// the turns in order (the speaker's name is the gateway's record, never the words), the bound and how many turns between
// experts are left before the person's turn, the positions side by side (by rule: each seat's own words, quoted — no
// merged summary), and the 결론 칸 — empty until the person types it. Nobody speaks unless a key here (or the messenger)
// says so: 「이름」에게, 이 말에 「이름」가 (넘기기), 모두에게 한 번씩, 그만.

/** Words as shown: a hidden or direction character is written out (⟦U+202E⟧), never applied — what is shown is what was said. */
const HIDDEN = /[\p{Cc}\p{Cf}\u2028\u2029\u034f\u115f\u1160\u180e\u3164\uffa0\ufe00-\ufe0f]/gu;
export const shownWords = (text: string) => text.replace(HIDDEN, (char) => (char === "\n" || char === "\t" ? char : `⟦U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟧`));

const TURN_STATE_WORD: Partial<Record<TableTurn["state"], string>> = { sending: "보내는 중", speaking: "말하는 중", stopped: "멈춤", failed: "끝나지 못함", unknown: "끝을 모름 — 다시 보내지 않았습니다", refused: "받지 않음" };

export function TablePage({ api, state, roomId, onClose, onOpenSession }: {
  api: Api; state: State; roomId: string; onClose: () => void;
  onOpenSession: (session: Session) => void;
}) {
  const { data, status, reload } = useTalkRead<TableView>(api, `table:${roomId}`, talkVersion(state.pkm), (client) => tableApi(client).view(roomId));
  const [words, setWords] = useState("");
  const [conclusion, setConclusion] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [line, setLine] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [summaryBy, setSummaryBy] = useState<string>("");
  const phone = api.isRemote;
  // The box shows the stored conclusion until the person starts editing it.
  useEffect(() => { setConclusion(null); }, [data?.room.conclusionAt]);
  if (!data) return <main className="project-view table-page" data-screen="table"><div className="pn-scroll"><div className="pn-column"><p className="team-quiet-line" role="status">{status === "error" ? "원탁을 읽지 못했습니다." : "원탁을 읽는 중입니다."}</p><button type="button" className="link" onClick={onClose}>돌아가기</button></div></div></main>;
  const { room, turns, sides, speaking, left } = data;
  const calls = tableApi(api);
  const ended = room.state === "ended";
  const seatOf = (seatId: string) => room.seats.find((seat) => seat.id === seatId) ?? null;
  const nameOf = (seat: TableSeat | null) => seat?.name ?? "전문가";
  const run = (key: string, action: () => Promise<unknown>, done?: string, after?: () => void) => {
    setBusy(key); setLine(null); setSaid(null);
    void action().then(() => { if (done) setSaid(done); after?.(); reload(); }, (reason) => setLine(messageOf(reason, "지금은 할 수 없습니다."))).finally(() => setBusy(null));
  };
  const text = words.trim();
  const act = (key: string, request: Parameters<typeof calls.act>[1]) => run(key, () => calls.act(room.id, request), undefined, () => setWords(""));
  const exchange = room.exchange ? `${nameOf(seatOf(room.exchange.a))} ↔ ${nameOf(seatOf(room.exchange.b))}` : null;
  const box = conclusion ?? room.conclusion ?? "";
  const locked = phone || ended || Boolean(busy);
  return (
    <main className="project-view table-page" data-screen="table" data-table-id={room.id} data-table-state={room.state}>
      <div className="pn-scroll">
        <div className="pn-column">
          <header className="pn-head table-head">
            <button type="button" className="link small table-back" onClick={onClose}><Icon name="bulb" size={13} /> 전문가로 돌아가기</button>
            <h1 className="table-title" data-table-title="">{TABLE_WORDS.name} 「{room.subject}」</h1>
            <p className="table-sub">의장은 나입니다 · {when(room.createdAt)}에 열었습니다{room.openedVia !== "pc" ? ` (${room.openedVia === "telegram" ? "텔레그램" : "Slack"}에서)` : ""}{room.state === "quiet" ? " · 하루 동안 부르지 않아 조용해졌습니다 — 부르면 다시 열립니다" : ended ? " · 마쳤습니다" : ""}</p>
            <p className="table-bound" data-table-bound={room.bound} data-table-left={left}>
              {TABLE_WORDS.boundLine(room.bound)} · {exchange ? `지금 주고받는 중(${exchange}) — 내 차례까지 ${left}번 남음` : speaking ? "말하는 중" : "지금은 내 차례입니다"}
            </p>
            <div className="table-head-keys">
              {speaking && !phone ? <button type="button" className="button" data-table-key="stop" disabled={Boolean(busy)} onClick={() => act("stop", { act: "stop" })}>그만</button> : null}
              {!phone ? <button type="button" className="button" data-table-key="keep" disabled={Boolean(busy)} onClick={() => run("keep", () => calls.keep(room.id).then((kept) => setSaid(`노트를 남겼습니다(${kept.where === "vault" ? "볼트의 받은편지함" : "원탁 폴더"}): 내 말 ${kept.mine}개 · 전문가의 말 ${kept.experts}개 · ${kept.conclusion ? "내 결론" : "결론 없음"}`)))}>{TABLE_WORDS.keep}</button> : null}
              {!phone ? <label className="table-messenger"><input type="checkbox" checked={room.messenger.length > 0} disabled={Boolean(busy) || ended} onChange={(event) => run("messenger", () => calls.messenger(room.id, event.target.checked), event.target.checked ? "메신저에서도 이 원탁을 이어 갑니다(짝지은 대화마다 주제 하나)." : "메신저로는 더 보내지 않습니다.")} /> 메신저에서도</label> : null}
              {!phone && !ended ? <button type="button" className="text-button" data-table-key="end" disabled={Boolean(busy)} onClick={() => act("end", { act: "end" })}>{TABLE_WORDS.end}</button> : null}
            </div>
            {line ? <p className="team-line" role="alert">{line}</p> : null}
            {said ? <p className="talk-said" role="status">{said}</p> : null}
          </header>

          <section className="expert-section" aria-label="자리">
            <SectionLabel>자리</SectionLabel>
            <ul className="table-seats">
              {room.seats.map((seat) => {
                const session = state.sessions[seat.sessionId];
                const waiting = session?.status === "awaitingApproval";
                return (
                  <li key={seat.id} className="table-seat" data-seat={seat.id} data-stance={seat.stance}>
                    <span className="table-seat-name">{seat.name}</span>
                    <span className="table-engine" data-engine={seat.provider}>{PROVIDER_LABEL[seat.provider]}</span>
                    <span className={`table-stance stance-${seat.stance}`} title={TABLE_STANCE_LINE[seat.stance]}>{TABLE_STANCE_LABEL[seat.stance]}</span>
                    {waiting ? <span className="table-wait-approval">허락을 기다립니다 — </span> : null}
                    {session ? <button type="button" className="link small" onClick={() => onOpenSession(session)}>{waiting ? "대화에서 정하기" : "이 자리의 대화"}</button> : null}
                  </li>
                );
              })}
            </ul>
          </section>

          <section className="expert-section" aria-label="차례">
            <SectionLabel count={turns.length}>차례</SectionLabel>
            {turns.length ? (
              <ol className="table-turns">
                {turns.map((turn) => {
                  const seat = turn.speaker.kind === "expert" ? seatOf(turn.speaker.seatId) : null;
                  const person = turn.speaker.kind === "person";
                  return (
                    <li key={turn.id} className={`table-turn${person ? " by-person" : ""}${turn.auto ? " auto" : ""}${turn.summary ? " ai-summary" : ""}`} data-turn-seq={turn.seq} data-turn-state={turn.state} data-speaker={person ? "person" : seat?.id}>
                      <div className="table-turn-head">
                        <span className="table-turn-who">{person ? "나(의장)" : nameOf(seat)}</span>
                        {seat ? <span className="table-engine">{PROVIDER_LABEL[seat.provider]}</span> : null}
                        {seat && seat.stance !== "plain" ? <span className={`table-stance stance-${seat.stance}`}>{TABLE_STANCE_LABEL[seat.stance]}</span> : null}
                        {turn.auto ? <span className="table-tag">전문가끼리</span> : null}
                        {turn.summary ? <span className="table-tag">AI의 정리 · 내가 청함 · 내 결론이 아님</span> : null}
                        {person && turn.speaker.kind === "person" && turn.speaker.via !== "pc" ? <span className="table-tag">{turn.speaker.via === "telegram" ? "텔레그램에서" : "Slack에서"}</span> : null}
                        {TURN_STATE_WORD[turn.state] ? <span className="table-turn-state">{TURN_STATE_WORD[turn.state]}</span> : null}
                      </div>
                      {turn.text ? <p className="table-turn-text">{shownWords(turn.text)}</p> : turn.line ? <p className="table-turn-line">{turn.line}</p> : null}
                      {seat && turn.state === "answered" && !speaking && !ended && !phone ? (
                        <div className="table-pass">
                          {room.seats.filter((other) => other.id !== seat.id).map((other) => (
                            <button key={other.id} type="button" className="text-button small" data-pass-to={other.id} disabled={Boolean(busy)} title="넘기기: 이 말에 그 전문가가 답합니다. 그다음 두 사람은 정한 횟수까지만 주고받습니다."
                              onClick={() => act(`pass:${turn.id}:${other.id}`, { act: "pass", fromTurnId: turn.id, seatId: other.id, ...(text ? { text } : {}) })}>이 말에 「{other.name}」가 답해 보기</button>
                          ))}
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ol>
            ) : <p className="team-muted expert-empty">아직 아무도 말하지 않았습니다. 내가 부를 때만 말합니다.</p>}
            {room.waitLine ? <p className="table-wait" role="status" data-table-wait="">{room.waitLine}</p> : null}
          </section>

          {!phone && !ended ? (
            <section className="expert-section table-chair" aria-label="의장">
              <SectionLabel>의장</SectionLabel>
              <textarea className="table-words" aria-label="내 말" placeholder="내 말 — 비워 두어도 됩니다. 부르는 사람에게 함께 갑니다." value={words} rows={3} maxLength={4000} onChange={(event) => setWords(event.target.value)} />
              <div className="table-chair-keys">
                {room.seats.map((seat) => (
                  <button key={seat.id} type="button" className="button" data-call={seat.id} disabled={locked || speaking} onClick={() => act(`call:${seat.id}`, { act: "call", seatId: seat.id, ...(text ? { text } : {}) })}>「{seat.name}」{TABLE_WORDS.call}</button>
                ))}
                <button type="button" className="button primary" data-table-key="all" disabled={locked || speaking} onClick={() => act("all", { act: "all", ...(text ? { text } : {}) })}>{TABLE_WORDS.all}</button>
                <button type="button" className="text-button" data-table-key="say" disabled={locked || speaking || !text} onClick={() => act("say", { act: "say", text })}>말만 남기기</button>
              </div>
              <p className="talk-hint">부르지 않으면 아무도 말하지 않습니다. 넘기기는 각 말 아래에 있습니다.</p>
              <div className="table-summary-ask">
                <select className="pn-input table-select" aria-label="정리를 청할 자리" value={summaryBy} onChange={(event) => setSummaryBy(event.target.value)} disabled={locked || speaking}>
                  <option value="">AI의 정리를 청할 자리…</option>
                  {room.seats.map((seat) => <option key={seat.id} value={seat.id}>{seat.name}</option>)}
                </select>
                <button type="button" className="text-button small" data-table-key="summary" disabled={locked || speaking || !summaryBy} onClick={() => act("summary", { act: "summary", seatId: summaryBy })}>정리 청하기</button>
                <span className="team-muted"> — 「AI의 정리」로 따로 표시되고, 결론 칸에는 들어가지 않습니다.</span>
              </div>
            </section>
          ) : null}

          <section className="expert-section" aria-label="나란히">
            <SectionLabel>나란히 — 서로 다른 생각</SectionLabel>
            <div className="table-sides" style={{ gridTemplateColumns: `repeat(${sides.length}, minmax(0, 1fr))` }}>
              {sides.map((side) => (
                <figure key={side.seatId} className="table-side" data-side={side.seatId}>
                  <figcaption><span className="table-seat-name">{side.name}</span> <span className={`table-stance stance-${side.stance}`}>{TABLE_STANCE_LABEL[side.stance]}</span>{side.seq ? <span className="team-muted"> · {side.seq}번째 말</span> : null}</figcaption>
                  {side.text ? <blockquote className="table-side-text">{shownWords(side.text)}</blockquote> : <p className="team-muted">아직 말하지 않았습니다.</p>}
                </figure>
              ))}
            </div>
            <p className="talk-hint">Workbench가 규칙으로 나란히 놓았습니다: 각자 가장 최근 차례의 자기 말 그대로입니다. 합친 정리가 아닙니다.</p>
          </section>

          <section className="expert-section table-conclusion" aria-label={TABLE_WORDS.conclusion}>
            <SectionLabel>{TABLE_WORDS.conclusion} — 내가 씀</SectionLabel>
            <textarea className="table-conclusion-box" aria-label="결론" data-conclusion="" placeholder="결론 없이 마쳐도 됩니다." value={box} rows={4} maxLength={8000} disabled={phone}
              onChange={(event) => setConclusion(event.target.value)} />
            <div className="table-chair-keys">
              <button type="button" className="button" data-table-key="conclude" disabled={phone || Boolean(busy) || box === (room.conclusion ?? "")} onClick={() => run("conclude", () => calls.conclude(room.id, box), box.trim() ? "결론을 적었습니다 — 내 말 그대로." : "결론 칸을 비웠습니다.")}>결론 저장</button>
              {room.conclusionAt ? <span className="team-muted">{when(room.conclusionAt)}{room.conclusionVia && room.conclusionVia !== "pc" ? ` · ${room.conclusionVia === "telegram" ? "텔레그램에서" : "Slack에서"}` : ""}</span> : null}
            </div>
            <p className="talk-hint">{TABLE_WORDS.conclusionEmpty}</p>
            {room.kept.length ? <p className="team-muted" data-table-kept={room.kept.length}>남긴 노트 {room.kept.length}개 — 마지막: {room.kept.at(-1)!.split("/").at(-1)}</p> : null}
          </section>
        </div>
      </div>
    </main>
  );
}
