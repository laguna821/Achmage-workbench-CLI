import { Fragment, useState } from "react";
import { OUTSIDE_CHOICES, OUTSIDE_LINE_MAX, OUTSIDE_QUESTION, type OutsideAnswer, type PersonLedger } from "@workbench/contracts";
import type { Api } from "../api.ts";
import type { State } from "../state.ts";
import { SectionLabel } from "../components/ui/SectionLabel.tsx";
import { botsVersion } from "../team/use-team.ts";
import { errorLine } from "../team/team-api.ts";
import { when } from "../team/team-words.ts";
import { ledgerApi } from "./ledger-api.ts";
import { COLUMNS, LEDGER_LEAD, LEDGER_TITLE, LIVE, OUTSIDE_SOME_HINT, OUTSIDE_WHY, TABLE_FOOT, groups } from "./ledger-words.ts";
import { useRunLedger, useWorkLedger } from "./use-ledger.ts";
import "../team/team.css";
import "./ledger.css";

// The person's ledger on screen (0.5.8 unit 51h; plan § 1.4 rider 5, Z1, rule 13). Three quiet places:
//   · the run card: ONE line — the gateway's own sentence, the same bytes as the project note's — opening to the list
//     (one plain sentence per recorded fact); while the run goes, the same line so far, marked 진행 중;
//   · the ended run's card: the outside row 「Workbench 밖에서 손으로 고친 것이 있었나요?」 (없음 / 있음(한 줄) / 건너뛰기) — a
//     passage, never a card, never in 「정할 것 N」, never counted, gone once answered or after its days;
//   · the project page: the project's ended runs side by side in the same units, the plan's expectation beside what
//     happened. No chart, percentage, badge, streak, ranking, total "saved" or colour for better / worse.

/** The line and the list it opens to. `open`: the list shown from the start (the project page's opened row). */
export function LedgerLine({ ledger, open = false }: { ledger: PersonLedger; open?: boolean }) {
  return (
    <details className="ledger-line-box" data-ledger-line-box={ledger.runId} open={open || undefined}>
      <summary>
        <span className="ledger-title">{LEDGER_TITLE}</span>
        {ledger.ended ? null : <span className="ledger-live" data-ledger-live="">{LIVE}</span>}
        <span className="ledger-line" data-ledger-line="">{ledger.line}</span>
      </summary>
      <LedgerList ledger={ledger} />
    </details>
  );
}

export function LedgerList({ ledger }: { ledger: PersonLedger }) {
  return (
    <dl className="ledger-list" data-ledger-list="">
      {groups(ledger).map((group) => (
        <Fragment key={group.unit}>
          <dt data-ledger-unit={group.unit}>{group.title}</dt>
          {group.rows.length ? group.rows.map((row, index) => <dd key={index}>{row}</dd>) : <dd className="ledger-quiet">{group.empty}</dd>}
        </Fragment>
      ))}
      <dt>권한 요청 기록</dt>
      {ledger.permissionLoops?.length ? ledger.permissionLoops.map((row, index) => (
        <dd key={index}>{row.stepSeq}단계 · 명령 {index + 1} · 관측된 허용 {row.approvals}회 (같은 명령 반복 {row.repeatedApprovals}회)
          {" · "}거부된 권한 재시도 {row.refusedRetries}회 · 최근 허용 후 공유 탭 실행 확인 {row.executionDelayMs == null ? "모름" : `${(row.executionDelayMs / 1000).toLocaleString("ko-KR", { maximumFractionDigits: 3 })}초`}</dd>
      )) : <dd className="ledger-quiet">같은 명령에 연결된 권한 기록이 없어 측정할 수 없습니다.</dd>}
    </dl>
  );
}

/** The quiet row on an ended run's card, while the gateway still offers it. */
export function OutsideRow({ api, ledger, onAnswered }: { api: Api; ledger: PersonLedger; onAnswered: (next: PersonLedger | null) => void }) {
  const [some, setSome] = useState(false);
  const [line, setLine] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (!ledger.ended || ledger.outside.state !== "open") return null;
  const send = (answer: OutsideAnswer) => {
    setBusy(true); setProblem(null);
    void ledgerApi(api).answerOutside(ledger.runId, answer === "some" && line.trim() ? { answer, line: line.trim() } : { answer }).then(
      (next) => onAnswered(next),
      (reason) => { setProblem(errorLine(reason)); onAnswered(null); },
    ).finally(() => setBusy(false));
  };
  const label = (id: OutsideAnswer) => OUTSIDE_CHOICES.find((choice) => choice.id === id)!.label;
  return (
    <div className="ledger-outside" role="group" aria-label={OUTSIDE_QUESTION} data-ledger-outside={ledger.runId}>
      <span className="ledger-outside-question">{OUTSIDE_QUESTION}</span>
      {some ? (
        <form className="ledger-outside-some" onSubmit={(event) => { event.preventDefault(); send("some"); }}>
          <input type="text" className="team-answer-field ledger-outside-field" value={line} maxLength={OUTSIDE_LINE_MAX} placeholder={OUTSIDE_SOME_HINT} aria-label={OUTSIDE_SOME_HINT} disabled={busy} autoFocus onChange={(event) => setLine(event.target.value)} />
          <button type="submit" className="button small" data-outside="some" disabled={busy}>{busy ? "보내는 중…" : "남기기"}</button>
          <button type="button" className="text-button small" disabled={busy} onClick={() => setSome(false)}>취소</button>
        </form>
      ) : (
        <span className="ledger-outside-keys">
          <button type="button" className="button small" data-outside="none" disabled={busy} onClick={() => send("none")}>{label("none")}</button>
          <button type="button" className="button small" data-outside="open-some" disabled={busy} onClick={() => setSome(true)}>{label("some")}</button>
          <button type="button" className="button small" data-outside="skip" disabled={busy} onClick={() => send("skip")}>{label("skip")}</button>
        </span>
      )}
      <span className="ledger-outside-why">{OUTSIDE_WHY}</span>
      {problem ? <span className="ledger-outside-problem" role="status">{problem}</span> : null}
    </div>
  );
}

/** On the project page's run card: the line (진행 중 while it runs) and, once ended, the outside row. */
export function RunLedger({ api, state, runId }: { api: Api; state: State; runId: string }) {
  const { data, set, reload } = useRunLedger(api, runId, botsVersion(state.pkm));
  if (!data) return null;
  return (
    <div className="ledger-run" data-ledger-run={runId}>
      <LedgerLine ledger={data} />
      <OutsideRow api={api} ledger={data} onAnswered={(next) => (next ? set(next) : reload())} />
    </div>
  );
}

/** The project page: the project's ended runs side by side (newest first), each opening to its line and list. */
export function WorkLedgerTable({ api, state, workId }: { api: Api; state: State; workId: string }) {
  const { data } = useWorkLedger(api, workId, botsVersion(state.pkm));
  const [opened, setOpened] = useState<string | null>(null);
  const runs = (data?.runs ?? []).filter((ledger) => ledger.ended).sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0));
  if (!runs.length && !data?.projectDecisions?.length) return null;
  return (
    <section className="pn-block ledger-page" aria-label={LEDGER_TITLE} data-ledger-work={workId}>
      <SectionLabel>{LEDGER_TITLE}</SectionLabel>
      <p className="ledger-lead">{LEDGER_LEAD}</p>
      {data?.projectDecisions?.length ? <details><summary>특정 일감에 속하지 않는 프로젝트 판단 · {data.projectDecisions.length}건</summary>
        <ul>{data.projectDecisions.map((entry) => <li key={entry.id}>{when(entry.at)} · {entry.title} · {entry.decision}</li>)}</ul></details> : null}
      <div className="ledger-table-wrap">
        <table className="ledger-table">
          <thead>
            <tr>
              <th scope="col">일감 · 끝난 때</th>
              {COLUMNS.map((column) => <th key={column.id} scope="col" data-ledger-col={column.id} title={column.full !== column.title ? column.full : undefined}>{column.title}</th>)}
            </tr>
          </thead>
          <tbody>
            {runs.map((ledger) => (
              <Fragment key={ledger.runId}>
                <tr data-ledger-row={ledger.runId}>
                  <th scope="row">
                    <button type="button" className="link small ledger-row-key" aria-expanded={opened === ledger.runId} onClick={() => setOpened(opened === ledger.runId ? null : ledger.runId)}>{ledger.title}</button>
                    <span className="ledger-row-when" data-ledger-when="">{ledger.endedAt !== null ? when(ledger.endedAt) : "끝난 때 모름"}</span>
                  </th>
                  {COLUMNS.map((column) => <td key={column.id} data-ledger-col={column.id}>{column.cell(ledger)}</td>)}
                </tr>
                {opened === ledger.runId ? (
                  <tr className="ledger-row-open" data-ledger-open={ledger.runId}>
                    <td colSpan={COLUMNS.length + 1}><LedgerLine ledger={ledger} open /></td>
                  </tr>
                ) : null}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      <p className="ledger-foot">{TABLE_FOOT}</p>
    </section>
  );
}
