import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import {
  HANDON_VIEW_LABEL, OPEN_INSIDE, REQUEST_LIMIT, REQUEST_PROMPT, RESULT_FACT_LABEL, VIEW_IS_NOT_ACCESS, type HandonView, type Received, type RunResults, type Session, type UserExpert, type UserTeam,
} from "@workbench/contracts";
import type { Api } from "../api.ts";
import { ToolsSheetOnOpen } from "../amend/ToolsSheet.tsx";
import type { State } from "../state.ts";
import { SectionLabel } from "../components/ui/SectionLabel.tsx";
import { RunCards } from "../team/StepCards.tsx";
import { errorLine } from "../team/team-api.ts";
import { botsVersion } from "../team/use-team.ts";
import { resultsApi } from "../results/results-api.ts";
import { ExportSheet, type ExportSubject } from "./ExportSheet.tsx";
import { GapsSheet } from "./GapsSheet.tsx";
import { handonApi } from "./handon-api.ts";
import "./handon.css";

// 쓰는 사람의 보기 (0.5.8 unit 55b, E1). Two views of a team and of an expert:
//   만드는 사람의 보기 — everything as before (the children: 작전지도, 허락 범위, 업무일지, the run card);
//   쓰는 사람의 보기 — one request line (「무엇을 맡길까요」 with the plan's own example), the results with their four facts in
//                     short form and 열기, a card ONLY when a judgement is needed, progress as one quiet line.
// 「안을 열어 보기」 opens the inside at any time — one key, no warning, nothing hidden for good. Which view opens first:
// the one last chosen for that team / expert (kept by the gateway); a team or expert that came in a bundle opens in the
// user's view. It is a VIEW: the same routes answer the same in both, no permission differs (VIEW_IS_NOT_ACCESS).

function useHandonRead<T>(read: () => Promise<T>, key: string, version: number) {
  const [value, setValue] = useState<{ key: string; data: T | null; off: boolean }>({ key, data: null, off: false });
  const [bump, setBump] = useState(0);
  useEffect(() => {
    let live = true;
    read().then((data) => { if (live) setValue({ key, data, off: false }); }, () => { if (live) setValue({ key, data: null, off: true }); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, version, bump]);
  return { data: value.key === key ? value.data : null, off: value.key === key && value.off, reload: useCallback(() => setBump((n) => n + 1), []) };
}

/** The bar above the maker's view: what it is, the switch, 건네기, 막힌 자리. */
function MakerBar({ label, onUser, onExport, onGaps, received, onReceived }: { label: string; onUser: () => void; onExport?: () => void; onGaps?: () => void; received: Received | null; onReceived?: () => void }) {
  return (
    <div className="handon-bar" data-handon-view="maker" title={VIEW_IS_NOT_ACCESS}>
      <span className="handon-bar-label">{HANDON_VIEW_LABEL.maker} · {label}</span>
      {received && onReceived ? <button type="button" className="link small" data-received-open="" onClick={onReceived}>받은 그대로</button> : null}
      {onGaps ? <button type="button" className="link small" data-gaps-open="" onClick={onGaps}>막힌 자리</button> : null}
      {onExport ? <button type="button" className="link small" data-export-open="" onClick={onExport}>건네기</button> : null}
      <button type="button" className="text-button small" data-view-user="" onClick={onUser}>{HANDON_VIEW_LABEL.user}로</button>
    </div>
  );
}

/** The request line (one input, one key) with the plan's own example. */
function RequestLine({ example, canRequest, why, onSend }: { example: string; canRequest: boolean; why: string | null; onSend: (text: string) => Promise<string> }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true); setLine(null);
    void onSend(text.trim()).then((said) => { setText(""); setLine(said); }, (reason) => setLine(errorLine(reason, "맡기지 못했습니다."))).finally(() => setBusy(false));
  };
  return (
    <form className="ui-card handon-request" onSubmit={submit} aria-label={REQUEST_PROMPT} data-request-line="">
      <label className="handon-request-label" htmlFor="handon-request-input">{REQUEST_PROMPT}</label>
      <span className="handon-request-row">
        <input id="handon-request-input" className="pn-input handon-request-input" value={text} maxLength={REQUEST_LIMIT} placeholder={example} disabled={!canRequest || busy} onChange={(event) => setText(event.target.value)} />
        <button type="submit" className="button primary" data-request-send="" disabled={!canRequest || busy || !text.trim()}>{busy ? "맡기는 중…" : "맡기기"}</button>
      </span>
      {!canRequest && why ? <span className="team-muted" data-request-why="">{why}</span> : null}
      {line ? <span className="team-muted" role="status">{line}</span> : null}
    </form>
  );
}

/** The results in short form: the file (열기) and its four facts as marks with short words. */
function ShortResults({ api, state, runId, onOpenDocument }: { api: Api; state: State; runId: string; onOpenDocument: (artifactId: string) => void }) {
  const { data } = useHandonRead<RunResults>(() => resultsApi(api).run(runId), `results:${runId}`, botsVersion(state.pkm));
  if (!data?.results.length) return null;
  const finals = data.results.some((result) => result.final) ? data.results.filter((result) => result.final) : data.results;
  return (
    <ul className="handon-results" aria-label="결과" data-user-results="">
      {finals.map((result) => (
        <li key={`${result.stepId}:${result.path}`} data-user-result={result.path}>
          <span className="handon-result-name">{result.name}</span>
          {result.artifactId ? <button type="button" className="button small" data-user-open={result.path} onClick={() => onOpenDocument(result.artifactId!)}>열기</button> : null}
          <span className="handon-facts">
            {result.facts.map((fact) => <span key={fact.kind} className="handon-fact" data-fact={fact.kind} data-fact-state={fact.state} title={`${RESULT_FACT_LABEL[fact.kind]}: ${fact.line}`}><span className="result-mark" aria-hidden="true" data-mark-kind={fact.kind} data-mark-state={fact.state} />{SHORT_FACT[fact.kind]}</span>)}
          </span>
        </li>
      ))}
    </ul>
  );
}
const SHORT_FACT = { claimed: "끝났다고 함", file: "파일 확인", review: "검토 봄", opened: "내가 엶" } as const;

/** 받은 그대로: the received file's own Markdown, read-only. */
function ReceivedSheet({ api, received, onClose }: { api: Api; received: Received; onClose: () => void }) {
  const { data, off } = useHandonRead(() => handonApi(api).receivedMain(received.id), `received:${received.id}`, 0);
  return (
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()} onKeyDown={(event) => event.key === "Escape" && onClose()}>
      <div className="nav-dialog handon-sheet" role="dialog" aria-modal="true" aria-label="받은 그대로" data-received-sheet="">
        <h2 className="handon-title">받은 그대로 · {received.title}</h2>
        <p className="handon-lead">받은 파일은 고치지 않고 그대로 둡니다. 고친 것은 내 사본(새 판)입니다.</p>
        <div className="handon-scroll">{data ? <pre className="handon-md">{data.text}</pre> : <p className="team-quiet-line">{off ? "받은 파일을 읽지 못했습니다." : "읽는 중입니다…"}</p>}</div>
        <div className="handon-keys"><button type="button" className="text-button" onClick={onClose}>닫기</button></div>
      </div>
    </div>
  );
}

type Sheet = "export" | "gaps" | "received" | null;

/** A project's team in two views; `children` is the maker's view (the 0.5.7 team page). */
export function TeamViews({ api, state, workId, onOpenSession, onOpenDocument, onToast, teamReady = false, children }: {
  api: Api; state: State; workId: string; onOpenSession: (session: Session) => void; onOpenDocument: (artifactId: string) => void; onToast?: (line: string) => void; teamReady?: boolean; children: ReactNode;
}) {
  const calls = handonApi(api);
  const connected = typeof (api as Partial<Api>).request === "function";
  const pc = connected && !api.isRemote;
  const { data, off, reload } = useHandonRead<UserTeam>(() => (pc ? calls.team(workId) : Promise.reject(new Error("off"))), `team:${workId}`, botsVersion(state.pkm));
  const [shown, setShown] = useState<HandonView | null>(null);
  const [sheet, setSheet] = useState<Sheet>(null);
  useEffect(() => { setShown(null); }, [workId]);
  const view = shown ?? data?.view;
  // The maker toolbar arrives after its data. Keep the one-time tools request outside the changing team panel.
  const showTools = connected && (data?.teamId ? view === "maker" : off && teamReady);
  const tools = <ToolsSheetOnOpen key={workId} api={api} workId={workId} enabled={showTools} />;
  if (!data?.teamId) return <>{children}{tools}</>;
  const choose = (next: HandonView) => { setShown(next); void calls.setView({ kind: "team", workId }, next).catch(() => undefined); };
  const subject: ExportSubject = { kind: "team", workId };
  const sheets = (
    <>
      {sheet === "export" ? <ExportSheet api={api} subject={subject} onClose={() => setSheet(null)} onToast={onToast} /> : null}
      {sheet === "gaps" ? <GapsSheet api={api} workId={workId} onClose={() => setSheet(null)} onToast={onToast} /> : null}
      {sheet === "received" && data.received ? <ReceivedSheet api={api} received={data.received} onClose={() => setSheet(null)} /> : null}
    </>
  );
  if (view === "maker") {
    return (
      <>
        <MakerBar label={data.title} received={data.received} onUser={() => choose("user")} onExport={() => setSheet("export")} onGaps={() => setSheet("gaps")} onReceived={() => setSheet("received")} />
        {children}
        {sheets}
        {tools}
      </>
    );
  }
  return (
    <>
      <section className="pn-block team-page handon-user" aria-label={`프로젝트 팀 · ${HANDON_VIEW_LABEL.user}`} data-handon-view="user" title={VIEW_IS_NOT_ACCESS}>
        <SectionLabel action={<button type="button" className="text-button small" data-view-maker="" onClick={() => choose("maker")}>{OPEN_INSIDE}</button>}>{data.title}{data.plan ? ` · 승인 ${data.plan.number}판` : ""}</SectionLabel>
        <RequestLine example={data.example} canRequest={data.canRequest} why={data.why} onSend={async (text) => { const started = await calls.requestTeam(workId, text); reload(); return started.line; }} />
        <p className="handon-progress" role="status" data-user-progress="">{data.progress}</p>
        {data.runId ? <RunCards api={api} state={state} runId={data.runId} withPause={false} onOpenSession={onOpenSession} /> : null}
        {data.runId ? <ShortResults api={api} state={state} runId={data.runId} onOpenDocument={onOpenDocument} /> : null}
        <span className="handon-foot">
          {data.received ? <button type="button" className="link small" data-received-open="" onClick={() => setSheet("received")}>받은 그대로</button> : null}
          <button type="button" className="link small" data-gaps-open="" onClick={() => setSheet("gaps")}>막힌 자리</button>
          <button type="button" className="link small" data-export-open="" onClick={() => setSheet("export")}>건네기</button>
        </span>
        {sheets}
      </section>
      {tools}
    </>
  );
}

/** An expert in two views; `children` is the maker's view (the 0.5.7 expert page). */
export function ExpertViews({ api, state, expertId, onOpenSession, onToast, children }: {
  api: Api; state: State; expertId: string; onOpenSession: (session: Session) => void; onToast?: (line: string) => void; children: ReactNode;
}) {
  const calls = handonApi(api);
  const pc = typeof (api as Partial<Api>).request === "function" && !api.isRemote;
  const { data } = useHandonRead<UserExpert>(() => (pc ? calls.expert(expertId) : Promise.reject(new Error("off"))), `expert:${expertId}`, botsVersion(state.pkm));
  const [shown, setShown] = useState<HandonView | null>(null);
  const [sheet, setSheet] = useState<Sheet>(null);
  useEffect(() => { setShown(null); }, [expertId]);
  if (!data) return <>{children}</>;
  const view = shown ?? data.view;
  const choose = (next: HandonView) => { setShown(next); void calls.setView({ kind: "expert", expertId }, next).catch(() => undefined); };
  const sheets = (
    <>
      {sheet === "export" ? <ExportSheet api={api} subject={{ kind: "expert", expertId }} onClose={() => setSheet(null)} onToast={onToast} /> : null}
      {sheet === "received" && data.received ? <ReceivedSheet api={api} received={data.received} onClose={() => setSheet(null)} /> : null}
    </>
  );
  if (view === "maker") return <><MakerBar label={data.name} received={data.received} onUser={() => choose("user")} onExport={() => setSheet("export")} onReceived={() => setSheet("received")} />{children}{sheets}</>;
  const desk = data.deskSessionId ? state.sessions[data.deskSessionId] : undefined;
  return (
    <section className="pn-block handon-user" aria-label={`전문가 · ${HANDON_VIEW_LABEL.user}`} data-handon-view="user" title={VIEW_IS_NOT_ACCESS}>
      <SectionLabel action={<button type="button" className="text-button small" data-view-maker="" onClick={() => choose("maker")}>{OPEN_INSIDE}</button>}>{data.name}</SectionLabel>
      <RequestLine example={data.example} canRequest={data.canRequest} why={data.why} onSend={async (text) => {
        const started = await calls.requestExpert(expertId, text);
        const session = started.sessionId ? state.sessions[started.sessionId] : undefined;
        if (session) onOpenSession(session);
        return started.line;
      }} />
      <p className="handon-progress" role="status">{desk ? (desk.status === "idle" || desk.status === "error" ? "맡긴 일이 없거나 끝났습니다. 답은 책상 대화에 있습니다." : "답을 쓰는 중입니다.") : "아직 맡긴 일이 없습니다."}{desk ? <> <button type="button" className="link small" onClick={() => onOpenSession(desk)}>책상 대화 열기</button></> : null}</p>
      <span className="handon-foot">
        {data.received ? <button type="button" className="link small" data-received-open="" onClick={() => setSheet("received")}>받은 그대로</button> : null}
        <button type="button" className="link small" data-export-open="" onClick={() => setSheet("export")}>건네기</button>
      </span>
      {sheets}
    </section>
  );
}
