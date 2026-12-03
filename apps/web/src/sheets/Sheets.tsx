import { Fragment, type ReactNode, useCallback, useEffect, useState } from "react";
import {
  SHEET_KEY_LABEL, SHEET_KIND_LABEL, WEEKDAY_LABEL, WEEKLY_ANSWER_LIMIT, WEEKLY_LAPSE_DAYS, WEEKLY_SOURCE,
  type JournalEntry, type Sheet, type SheetLine, type SheetMade, type SheetSource, type WeeklyAnswer, type WeeklyFormat, type WeeklyPage, type WeeklyTemplate, type WeeklyView,
} from "@workbench/contracts";
import type { Api } from "../api.ts";
import type { State } from "../state.ts";
import { botsVersion } from "../team/use-team.ts";
import { errorLine, teamApi } from "../team/team-api.ts";
import { useWorkLedger } from "../ledger/use-ledger.ts";
import { sheetsApi } from "./sheets-api.ts";
import "./sheets.css";

// The three pages made by rule on screen (0.5.8 unit 55c).
//   · the run card and the project page: two quiet keys, 「넘겨주는 글 만들기」 and 「보여 줄 한 장」 — pressed, the gateway
//     makes the page from its records (no model) and saves it as a document of the project; the page shows here as the
//     Markdown it is, each line with the records it came from (업무일지 · 문서 · 카드 …) as small links;
//   · 지금 (home): a weekly page waiting as ONE quiet row (not a card, not counted), gone by itself after its days;
//     「열기」 shows it, 「남기기」 keeps it as a new note (the vault's inbox when there is one);
//   · 설정 › 메신저, under 「먼저 꺼내는 말」: the weekly switch (off by default), its day and hour, and the template editor.

const pad = (value: number) => String(value).padStart(2, "0");
/** 12-03 14:05 (this PC's time). */
export const when = (at: number) => { const date = new Date(at); return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`; };
const dayOf = (at: number) => when(at).slice(0, 5);

/** What a source link opens (the hosts decide how). */
export type SheetOpeners = { journal?: (runId: string) => Promise<JournalEntry[]>; onOpenDocument?: (artifactId: string) => void; onOpenWork?: (workId: string) => void; onOpenSession?: (sessionId: string) => void };

/** The page's own backslashes off (the file keeps them: no tag, link or embed is made by record text). */
const shown = (text: string) => text.replace(/\\([\\[\]<#%:/>+!-])/g, "$1");

function SourceLink({ source, open }: { source: SheetSource; open: SheetOpeners }) {
  const [entry, setEntry] = useState<JournalEntry | null>(null);
  const [problem, setProblem] = useState("");
  const target = source.open;
  if (source.kind === "journal" && target?.kind === "run" && open.journal) {
    const read = async () => {
      if (entry) { setEntry(null); return; }
      try {
        const found = (await open.journal!(target.runId)).find((row) => row.id === source.id);
        setEntry(found ?? null); setProblem(found ? "" : "당시 일지 항목을 찾지 못했습니다.");
      } catch (e) { setProblem(errorLine(e)); }
    };
    return <span><button type="button" className="link small sheet-source" aria-expanded={!!entry} data-sheet-source="journal" onClick={() => void read()}>{source.label}</button>
      {entry && <span className="sheet-source-entry"> {entry.who} · {entry.title}{entry.attempt !== undefined ? ` · ${entry.attempt}번째 시도` : ""} · {entry.checked}
        {entry.judgement ? ` · 판단: ${entry.judgement}` : ""}{entry.decision ? ` · 사람의 결정: ${entry.decision}` : ""}{entry.next ? ` · 다음: ${entry.next}` : ""}</span>}{problem && <span role="alert">{problem}</span>}</span>;
  }
  const act = target?.kind === "document" && target.artifactId && open.onOpenDocument ? () => open.onOpenDocument!(target.artifactId!)
    : (target?.kind === "run" || target?.kind === "work") && open.onOpenWork ? () => open.onOpenWork!(target.workId)
    : target?.kind === "talk" && open.onOpenSession ? () => open.onOpenSession!(target.sessionId)
    : null;
  return act
    ? <button type="button" className="link small sheet-source" data-sheet-source={source.kind} title="이 줄이 나온 기록" onClick={act}>{source.label}</button>
    : <span className="sheet-source sheet-source-plain" data-sheet-source={source.kind} title="이 줄이 나온 기록">{source.label}</span>;
}

function SheetRow({ line, open }: { line: SheetLine; open: SheetOpeners }) {
  const text = line.text;
  const heading = /^(#{1,3}) (.*)$/.exec(text);
  if (heading) {
    const level = heading[1]!.length;
    const Tag = (level === 1 ? "h3" : level === 2 ? "h4" : "h5") as "h3";
    return <Tag className={`sheet-h${level}`} data-sheet-line={line.line}>{shown(heading[2]!)}</Tag>;
  }
  const quote = text === ">" || text.startsWith("> ");
  const nested = text.startsWith("  - ");
  const item = /^(- |\d+\. )/.test(text) || nested;
  return (
    <p className={`sheet-line${quote ? " sheet-quote" : ""}${item ? " sheet-item" : ""}${nested ? " sheet-nested" : ""}`} data-sheet-line={line.line} data-sheet-fixed={line.fixed ? "" : undefined}>
      <span className="sheet-text">{line.author === "person" ? text.slice(2) : shown(quote ? text.slice(2) : text)}</span>
      {line.sources.length ? <span className="sheet-sources" aria-label="이 줄이 나온 기록">{line.sources.slice(0, 4).map((source) => <SourceLink key={`${source.kind}:${source.id}`} source={source} open={open} />)}{line.sources.length > 4 ? <span className="sheet-source sheet-source-plain">외 {line.sources.length - 4}</span> : null}</span> : null}
    </p>
  );
}

/** A page as the Markdown it is: rendered line by line with its sources; the file itself one press away. */
export function SheetView({ sheet, made, open = {}, editor }: { sheet: Sheet; made?: SheetMade | null; open?: SheetOpeners; editor?: (line: number) => ReactNode }) {
  const [raw, setRaw] = useState(false);
  return (
    <article className="sheet" data-sheet={sheet.kind} aria-label={sheet.title}>
      <div className="sheet-bar">
        <span className="sheet-kind">{SHEET_KIND_LABEL[sheet.kind]} · {when(sheet.madeAt)}에 {sheet.reflection ? "업무 기록을 모음" : "기록에서 규칙으로 만듦"}</span>
        {made?.document ? (
          made.document.artifactId && open.onOpenDocument
            ? <button type="button" className="link small" data-sheet-document="" onClick={() => open.onOpenDocument!(made.document!.artifactId!)}>문서 「{made.document.name}」{made.document.revision ? ` ${made.document.revision}판` : ""} 열기</button>
            : <span className="team-muted" data-sheet-document="">문서 「{made.document.name}」{made.document.revision ? ` ${made.document.revision}판` : ""}</span>
        ) : null}
        <button type="button" className="text-button small" aria-pressed={raw} data-sheet-raw="" onClick={() => setRaw(!raw)}>{raw ? "읽기 좋게" : "Markdown 그대로"}</button>
      </div>
      {made?.problem ? <p className="team-muted" role="status">{made.problem}</p> : null}
      {sheet.notes.map((note) => <p key={note} className="sheet-note" role="status">{note}</p>)}
      {raw ? <pre className="sheet-raw" data-sheet-markdown="">{sheet.markdown}</pre> : (
        <div className="sheet-body" data-sheet-body="">{sheet.lines.map((line) => <Fragment key={line.line}><SheetRow line={line} open={open} />{editor?.(line.line)}</Fragment>)}</div>
      )}
    </article>
  );
}

type Making = { kind: "handover" | "showcase"; busy: boolean; made: SheetMade | null; problem: string | null };

function useMaking() {
  const [state, setState] = useState<Making | null>(null);
  const make = useCallback((kind: "handover" | "showcase", request: () => Promise<SheetMade>) => {
    setState({ kind, busy: true, made: null, problem: null });
    void request().then((made) => setState({ kind, busy: false, made, problem: null }), (reason) => setState({ kind, busy: false, made: null, problem: errorLine(reason) }));
  }, []);
  return { state, make, close: () => setState(null) };
}

function Made({ making, open, onClose }: { making: Making | null; open: SheetOpeners; onClose: () => void }) {
  if (!making) return null;
  return (
    <div className="sheet-made" data-sheet-made={making.kind}>
      {making.busy ? <p className="team-muted" role="status">기록에서 {SHEET_KIND_LABEL[making.kind]}을 만드는 중…</p> : null}
      {making.problem ? <p className="team-muted" role="status">{making.problem}</p> : null}
      {making.made ? <SheetView sheet={making.made.sheet} made={making.made} open={open} /> : null}
      {!making.busy ? <button type="button" className="text-button small" data-sheet-close="" onClick={onClose}>닫기</button> : null}
    </div>
  );
}

/** The run card's two keys. */
export function RunSheetKeys({ api, runId, open = {} }: { api: Api; runId: string; open?: SheetOpeners }) {
  const { state, make, close } = useMaking();
  if (api.isRemote) return null;
  return (
    <div className="sheet-keys" data-sheet-keys={runId}>
      <span className="sheet-keys-row">
        <button type="button" className="text-button small" data-sheet-key="handover" disabled={state?.busy} onClick={() => make("handover", () => sheetsApi(api).runHandover(runId))}>{SHEET_KEY_LABEL.handover}</button>
        <button type="button" className="text-button small" data-sheet-key="showcase" disabled={state?.busy} onClick={() => make("showcase", () => sheetsApi(api).runShowcase(runId))}>{SHEET_KEY_LABEL.showcase}</button>
        <span className="team-muted sheet-keys-why">기록에서 규칙으로 만든 한 장 — 프로젝트의 문서로 남고, 파일 그대로 건넬 수 있습니다</span>
      </span>
      <Made making={state} open={{ ...open, journal: async (id) => (await teamApi(api).run(id)).journal }} onClose={close} />
    </div>
  );
}

/** The project page's two keys (the whole project; the latest repeated plan). Shown once the project has a run. */
export function WorkSheetKeys({ api, state: app, workId, open = {} }: { api: Api; state: State; workId: string; open?: SheetOpeners }) {
  const { state, make, close } = useMaking();
  const { data } = useWorkLedger(api, workId, botsVersion(app.pkm));
  if (api.isRemote || !data?.runs.length) return null;
  return (
    <section className="pn-block sheet-keys sheet-work" aria-label="한 장으로" data-sheet-work={workId}>
      <span className="sheet-keys-row">
        <button type="button" className="text-button small" data-sheet-key="work-handover" disabled={state?.busy} onClick={() => make("handover", () => sheetsApi(api).workHandover(workId))}>{SHEET_KEY_LABEL.handover}</button>
        <button type="button" className="text-button small" data-sheet-key="work-showcase" disabled={state?.busy} onClick={() => make("showcase", () => sheetsApi(api).workShowcase(workId))}>{SHEET_KEY_LABEL.showcase}</button>
        <span className="team-muted sheet-keys-why">이 프로젝트의 일감 전부(넘겨주는 글) · 되풀이하는 일의 앞뒤(보여 줄 한 장)</span>
      </span>
      <Made making={state} open={{ ...open, journal: async (id) => (await teamApi(api).run(id)).journal }} onClose={close} />
    </section>
  );
}

// ── 주간 돌아보기 ────────────────────────────────────────────────────────────────────────────────

const span = (page: Pick<WeeklyPage, "from" | "until">) => `${dayOf(page.from)} ~ ${dayOf(page.until - 1)}`;

function useWeeklyRead<T>(api: Api, version: number, read: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [status, setStatus] = useState<"loading" | "ok" | "off">("loading");
  const [bump, setBump] = useState(0);
  useEffect(() => {
    if (api.isRemote || typeof (api as Partial<Api>).request !== "function") { setStatus("off"); return; }
    let live = true;
    read().then((value) => { if (live) { setData(value); setStatus("ok"); } }, () => { if (live) setStatus("off"); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, version, bump]);
  return { data, status, set: setData, reload: () => setBump((n) => n + 1) };
}

/** 지금: the weekly page as ONE quiet row while it is offered (never a card, never counted). */
export function NowWeekly({ api, state, now, open = {} }: { api: Api; state: State; now?: () => number; open?: SheetOpeners }) {
  const { data, reload } = useWeeklyRead(api, botsVersion(state.pkm), () => sheetsApi(api).live());
  const [opened, setOpened] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, { page: WeeklyPage; answers: WeeklyAnswer[] }>>({});
  const [line, setLine] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const at = (now ?? Date.now)();
  const live = (data ?? []).filter((page) => (page.state === "offered" || page.state === "opened") && page.lapseAt > at);
  const pages = [...live, ...Object.values(drafts).filter((draft) => !live.some((page) => page.id === draft.page.id)).map((draft) => draft.page)];
  if (!pages.length) return line ? <p className="team-muted sheet-weekly-line" role="status">{line}</p> : null;
  const openPage = (page: WeeklyPage) => {
    if (opened === page.id) { setOpened(null); return; }
    setOpened(page.id);
    if (page.state === "offered") void sheetsApi(api).open(page.id).catch(() => undefined);
  };
  const keep = (page: WeeklyPage) => {
    setBusy(true); setLine(null);
    const answers = drafts[page.id]?.answers.filter((answer) => answer.text.trim());
    void sheetsApi(api).keep(page.id, answers).then(
      (kept) => {
        setDrafts((current) => { const next = { ...current }; delete next[page.id]; return next; });
        setLine(`노트로 남겼습니다 — ${kept.kept?.where === "vault" ? "볼트의 받은편지함" : "Workbench의 주간 돌아보기 폴더"}: ${kept.kept?.path.split(/[\\/]/).at(-1) ?? ""}`); reload();
      },
      (reason) => { setLine(errorLine(reason)); reload(); },
    ).finally(() => setBusy(false));
  };
  const change = (page: WeeklyPage, answer: WeeklyAnswer) => {
    setDrafts((current) => {
      const answers = (current[page.id]?.answers ?? []).filter((prior) => prior.prompt !== answer.prompt);
      if (answer.text) answers.push(answer);
      const next = { ...current };
      if (answers.length) next[page.id] = { page, answers }; else delete next[page.id];
      return next;
    });
  };
  const editor = (page: WeeklyPage, line: number) => {
    const reflection = page.sheet.reflection;
    if (!reflection) return null;
    const prompt = reflection.questions.findIndex((entry) => entry.headingLine === line);
    if (prompt < 0) return null;
    const question = reflection.questions[prompt]!.question;
    const answer = drafts[page.id]?.answers.find((entry) => entry.prompt === prompt) ?? { prompt, text: "" };
    const facts = page.sheet.lines.filter((entry) => entry.line < reflection.questions[0]!.headingLine && entry.sources.length);
    return (
      <div className="sheet-answer">
        <textarea className="pn-input" rows={2} aria-label={question} maxLength={WEEKLY_ANSWER_LIMIT} value={answer.text} onChange={(event) => change(page, { ...answer, text: event.target.value })} />
        {answer.text.trim() && facts.length > 0 && <label>함께 남길 업무 기록
          <select className="pn-input" aria-label={`${question} 근거`} value={answer.evidenceLine ?? ""} onChange={(event) => change(page, { prompt, text: answer.text, ...(event.target.value ? { evidenceLine: Number(event.target.value) } : {}) })}>
            <option value="">선택하지 않음</option>
            {facts.map((entry) => <option key={entry.line} value={entry.line}>{shown(entry.text.replace(/^- /, ""))}</option>)}
          </select>
        </label>}
      </div>
    );
  };
  return (
    <section className="sheet-now" aria-label="주간 돌아보기" data-now-weekly="">
      {pages.map((page) => (
        <div key={page.id} className="sheet-now-row" data-weekly-page={page.id}>
          <p className="sheet-now-head">
            <span className="sheet-now-title">주간 돌아보기 한 장이 왔습니다 · {span(page)}</span>
            <span className="sheet-now-keys">
              <button type="button" className="button small" data-weekly-open="" aria-expanded={opened === page.id} onClick={() => openPage(page)}>{opened === page.id ? "접기" : "열기"}</button>
              <button type="button" className="button small" data-weekly-keep="" disabled={busy} onClick={() => keep(page)}>남기기</button>
            </span>
          </p>
          <p className="team-muted sheet-now-why">업무 기록을 열어 보고 원하는 질문에만 내 말을 남길 수 있습니다. 그대로 두면 {when(page.lapseAt)}에 저절로 사라집니다.</p>
          {opened === page.id ? <SheetView sheet={page.sheet} open={open} editor={(line) => editor(page, line)} /> : null}
        </div>
      ))}
      {line ? <p className="team-muted sheet-weekly-line" role="status">{line}</p> : null}
    </section>
  );
}

/** 설정 › 메신저, under 「먼저 꺼내는 말」: the switch (off by default), the day and hour, the template. */
export function WeeklySetting({ api, version = 0 }: { api: Api; version?: number }) {
  const { data, status, set, reload } = useWeeklyRead<WeeklyView>(api, version, () => sheetsApi(api).weekly());
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [archive, setArchive] = useState<WeeklyPage | null>(null);
  if (status === "off" || api.isRemote) return null;
  if (!data) return <section className="said-first sheet-weekly" data-weekly-setting=""><p className="said-first-note">읽는 중입니다.</p></section>;
  const save = (input: { on?: boolean; day?: number; hour?: number }) => {
    setBusy(true); setLine(null);
    void sheetsApi(api).setWeekly(input).then((view) => { set(view); setLine("저장했습니다."); }, (reason) => setLine(errorLine(reason))).finally(() => setBusy(false));
  };
  const saveTemplate = (text: string) => {
    setBusy(true); setLine(null);
    void sheetsApi(api).setTemplate(text, data.template.format).then((template: WeeklyTemplate) => { set({ ...data, template }); setEditing(null); setLine(template.problem ? `저장했지만 그대로 쓰지 못합니다 — 기본 질문으로 만듭니다: ${template.problem}` : "양식을 저장했습니다. 다음 한 장부터 이 문구로 만듭니다."); reload(); }, (reason) => setLine(errorLine(reason))).finally(() => setBusy(false));
  };
  const { settings, template } = data;
  const select = (format: WeeklyFormat) => {
    setBusy(true); setLine(null);
    void sheetsApi(api).selectTemplate(format).then((selected) => { set({ ...data, template: selected }); setEditing(null); }, (reason) => setLine(errorLine(reason))).finally(() => setBusy(false));
  };
  const readArchive = (id: string) => {
    setBusy(true); setLine(null);
    void sheetsApi(api).archived(id).then(setArchive, (reason) => setLine(errorLine(reason))).finally(() => setBusy(false));
  };
  return (
    <section className="said-first sheet-weekly" aria-label="주간 돌아보기" data-weekly-setting="">
      <p className="said-first-head">주간 돌아보기</p>
      <label className="said-first-row">
        <input type="checkbox" data-weekly-on="" checked={settings.on} disabled={busy} onChange={(event) => save({ on: event.target.checked })} />
        <span>일주일에 한 번, 이번 주 기록으로 채운 한 장 받기</span>
      </label>
      <p className="said-first-note">기본은 꺼져 있습니다. 켜면 고른 요일 · 시각(이 PC의 시각)에 한 장을 만들어 「지금」에 한 줄로 둡니다. 답하지 않으면 {WEEKLY_LAPSE_DAYS}일 뒤 사라지고, 같은 주는 다시 만들지 않습니다. 메신저로는 위의 「하루에 먼저 꺼내는 말」 수 안에서만 갑니다.</p>
      <label className="said-first-row">
        <span>요일</span>
        <select className="pn-input" aria-label="주간 돌아보기 요일" data-weekly-day="" value={settings.day} disabled={busy} onChange={(event) => save({ day: Number(event.target.value) })}>
          {WEEKDAY_LABEL.map((label, index) => <option key={label} value={index}>{label}</option>)}
        </select>
        <span>시각</span>
        <select className="pn-input" aria-label="주간 돌아보기 시각" data-weekly-hour="" value={settings.hour} disabled={busy} onChange={(event) => save({ hour: Number(event.target.value) })}>
          {Array.from({ length: 24 }, (_, hour) => <option key={hour} value={hour}>{hour}시</option>)}
        </select>
      </label>
      {settings.on && data.next ? <p className="said-first-today" data-weekly-next="">다음 한 장: {when(data.next)}</p> : null}
      <div className="sheet-template" data-weekly-template="">
        <label className="said-first-row">주간 양식
          <select className="pn-input" aria-label="주간 양식" disabled={busy || editing !== null} value={template.format} onChange={(event) => select(event.target.value as WeeklyFormat)}>
            <option value="dikm">0.5.9 · DIKM 주간 질문</option>
            <option value="legacy">0.5.8 · 이전 양식</option>
          </select>
        </label>
        {template.format === "dikm" && <p className="said-first-note">질문 출처 · {WEEKLY_SOURCE}</p>}
        <p className="said-first-note">질문 문구는 양식 파일 「{template.path.split(/[\\/]/).at(-1)}」에 있습니다. {template.own ? "내가 고친 양식을 씁니다." : "기본 양식을 내 말로 고칠 수 있습니다."}</p>
        <ol className="sheet-template-questions">{template.questions.map((question) => <li key={question}>{question}</li>)}</ol>
        <p className="said-first-note">비워 두는 칸: {template.inner.join(" · ")}</p>
        {template.problem ? <p className="sheet-note" role="status">양식을 그대로 쓰지 못해 기본 질문으로 만듭니다: {template.problem}</p> : null}
        {editing === null
          ? <button type="button" className="text-button small" data-weekly-edit="" onClick={() => setEditing(template.text)}>양식 고치기</button>
          : (
            <form className="sheet-template-form" onSubmit={(event) => { event.preventDefault(); saveTemplate(editing); }}>
              <textarea className="pn-input sheet-template-text" aria-label="주간 돌아보기 양식" data-weekly-template-text="" rows={14} value={editing} onChange={(event) => setEditing(event.target.value)} />
              <span className="sheet-keys-row">
                <button type="submit" className="button small" data-weekly-template-save="" disabled={busy}>저장</button>
                <button type="button" className="text-button small" onClick={() => setEditing(null)}>취소</button>
              </span>
            </form>
          )}
      </div>
      {Boolean(data.archive?.length) && <details className="sheet-template">
        <summary>남긴 주간지</summary>
        {data.archive!.map((entry) => <button type="button" key={entry.id} className="link small" disabled={busy} onClick={() => readArchive(entry.id)}>{entry.week} 주간지 열기</button>)}
        {archive && <><p className="team-muted">{archive.kept?.path}</p><SheetView sheet={archive.sheet} /></>}
      </details>}
      {line ? <p className="said-first-said" role="status">{line}</p> : null}
    </section>
  );
}
