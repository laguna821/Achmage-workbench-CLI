import { useState } from "react";
import { TABLE_BOUND, TABLE_SEATS, TABLE_STANCES, TABLE_STANCE_LABEL, TABLE_STANCE_LINE, TABLE_WORDS, type Expert, type TableStance, type TableSummary } from "@workbench/contracts";
import type { Api } from "../api.ts";
import type { State } from "../state.ts";
import { Icon } from "../components/Icon.tsx";
import { SectionLabel } from "../components/ui/SectionLabel.tsx";
import { when } from "../team/team-words.ts";
import { useExperts, expertsVersion } from "../experts/use-experts.ts";
import { messageOf } from "../talk/talk-api.ts";
import { talkVersion, useTalkRead } from "../talk/use-talk.ts";
import { tableApi } from "./table-api.ts";
import "./table.css";

// The expert's page, section 원탁 (0.5.8 54a): 「원탁 열기」 — a subject, this expert and one or two others, each seat's
// stance (자기 자리대로 / 반대 심문), how many turns the experts may exchange before my turn (0–4, 2 if untouched), and
// whether the room goes to the messenger too. Then the rooms this expert sat at. An invitation, never a required step:
// nothing here is counted or marked unread.

const STATE_WORD: Record<TableSummary["state"], string> = { open: "열림", quiet: "조용함", ended: "마침" };

export function ExpertTables({ api, state, expert, phone, onOpenRoom }: { api: Api; state: State; expert: Expert; phone: boolean; onOpenRoom: (roomId: string) => void }) {
  const { data, status, reload } = useTalkRead<TableSummary[]>(api, api.isRemote ? null : `table:expert:${expert.id}`, talkVersion(state.pkm), (client) => tableApi(client).rooms(expert.id));
  const experts = useExperts(api, expertsVersion(state.pkm));
  const [sheet, setSheet] = useState(false);
  const [subject, setSubject] = useState("");
  const [others, setOthers] = useState<string[]>([]);
  const [stances, setStances] = useState<Record<string, TableStance>>({});
  const [bound, setBound] = useState<number>(TABLE_BOUND.default);
  const [messenger, setMessenger] = useState(false);
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  if (status === "off" || api.isRemote) return null;
  const candidates = (experts.data?.rows ?? []).map((row) => row.expert).filter((entry) => entry.id !== expert.id && entry.state !== "retired");
  const seatIds = [expert.id, ...others];
  const ready = subject.trim().length > 0 && seatIds.length >= TABLE_SEATS.min && seatIds.length <= TABLE_SEATS.max;
  const toggle = (id: string) => setOthers((current) => (current.includes(id) ? current.filter((entry) => entry !== id) : current.length < TABLE_SEATS.max - 1 ? [...current, id] : current));
  const open = () => {
    setBusy(true); setLine(null);
    void tableApi(api).open({ subject: subject.trim(), seats: seatIds.map((expertId) => ({ expertId, stance: stances[expertId] ?? "plain" })), bound, messenger })
      .then((view) => { setSheet(false); setSubject(""); setOthers([]); setStances({}); setBound(TABLE_BOUND.default); setMessenger(false); reload(); onOpenRoom(view.room.id); },
        (reason) => setLine(messageOf(reason, "원탁을 열지 못했습니다.")))
      .finally(() => setBusy(false));
  };
  const rooms = data ?? [];
  const nameOf = (id: string) => (id === expert.id ? expert.name : candidates.find((entry) => entry.id === id)?.name ?? "전문가");
  return (
    <section className="expert-section table-expert" aria-label={TABLE_WORDS.name} data-expert-tables="">
      <SectionLabel action={!phone && expert.state !== "retired" ? <button type="button" className="text-button small" data-table-key="open" onClick={() => setSheet(!sheet)}><Icon name="chat" size={13} /> {TABLE_WORDS.open}</button> : null}>{TABLE_WORDS.name}</SectionLabel>
      <p className="team-muted expert-empty">두세 전문가와 한 주제를 놓고 이야기합니다. 의장은 나이고, 내가 부를 때만 말합니다. 결론은 내가 씁니다(쓰지 않아도 됩니다).</p>
      {sheet ? (
        <div className="table-open-sheet" role="group" aria-label={TABLE_WORDS.open}>
          <label className="table-field">무엇을 이야기할까요<input type="text" className="pn-input" aria-label="주제" value={subject} maxLength={200} placeholder="예: MFT는 정말 짧아야 할까" onChange={(event) => setSubject(event.target.value)} /></label>
          <p className="talk-sub">자리({TABLE_SEATS.min}–{TABLE_SEATS.max}명)</p>
          <ul className="table-open-seats">
            {[expert, ...candidates].map((entry) => {
              const seated = seatIds.includes(entry.id);
              return (
                <li key={entry.id} data-open-seat={entry.id}>
                  <label><input type="checkbox" checked={seated} disabled={entry.id === expert.id || (!seated && seatIds.length >= TABLE_SEATS.max)} onChange={() => toggle(entry.id)} /> {entry.name}</label>
                  {seated ? (
                    <select className="pn-input table-select" aria-label={`${entry.name}의 자리`} value={stances[entry.id] ?? "plain"} onChange={(event) => setStances({ ...stances, [entry.id]: event.target.value as TableStance })}>
                      {TABLE_STANCES.map((stance) => <option key={stance} value={stance}>{TABLE_STANCE_LABEL[stance]}</option>)}
                    </select>
                  ) : null}
                  {seated && (stances[entry.id] ?? "plain") !== "plain" ? <span className="talk-hint"> {TABLE_STANCE_LINE[stances[entry.id]!]}</span> : null}
                </li>
              );
            })}
          </ul>
          {!candidates.length ? <p className="team-muted">함께 앉힐 다른 전문가가 아직 없습니다.</p> : null}
          <label className="table-field">전문가끼리 주고받는 횟수(내 차례 없이)
            <select className="pn-input table-select" aria-label="전문가끼리 주고받는 횟수" value={bound} onChange={(event) => setBound(Number(event.target.value))}>
              {Array.from({ length: TABLE_BOUND.max - TABLE_BOUND.min + 1 }, (_, index) => TABLE_BOUND.min + index).map((value) => <option key={value} value={value}>{value}번</option>)}
            </select>
          </label>
          <p className="talk-hint">{TABLE_WORDS.boundLine(bound)}. 이 수는 원탁 머리에 고정되고, Workbench가 셉니다.</p>
          <label className="table-messenger"><input type="checkbox" checked={messenger} onChange={(event) => setMessenger(event.target.checked)} /> 메신저에서도 이어 가기(짝지은 대화마다 주제 하나)</label>
          <div className="table-chair-keys">
            <button type="button" className="button primary" data-table-key="open-now" disabled={!ready || busy} onClick={open}>{busy ? "여는 중…" : `${seatIds.map(nameOf).map((name) => `「${name}」`).join(", ")}와 열기`}</button>
            <button type="button" className="text-button" onClick={() => setSheet(false)}>닫기</button>
          </div>
          {line ? <p className="team-line" role="alert">{line}</p> : null}
        </div>
      ) : null}
      {rooms.length ? (
        <ul className="expert-rows table-rooms" aria-label="원탁 목록">
          {rooms.map((room) => (
            <li key={room.id} data-table-room={room.id}>
              <button type="button" className="link" onClick={() => onOpenRoom(room.id)}><Icon name="chat" size={14} /> {room.subject}</button>
              <span className="team-muted"> · {room.seats.map((seat) => `「${seat.name}」${seat.stance !== "plain" ? `(${TABLE_STANCE_LABEL[seat.stance]})` : ""}`).join(", ")} · {STATE_WORD[room.state]} · 말 {room.turns}개{room.conclusion ? " · 결론 있음" : ""} · {when(room.lastActAt)}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
