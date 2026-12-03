import { useCallback, useEffect, useState } from "react";
import { HAND_OVER_LABEL, RESULT_FACT_LABEL, basisCountLine, convertedToolWords, type Artifact, type DoneCriterion, type ResultFact, type RunResult, type RunResults, type WorkflowRun } from "@workbench/contracts";
import type { Api } from "../api.ts";
import type { State } from "../state.ts";
import { botsVersion } from "../team/use-team.ts";
import { errorLine } from "../team/team-api.ts";
import { resultsApi } from "./results-api.ts";
import "./results.css";
import { usePhoneCommand } from "../phone/phone-command.ts";
import { PhoneResultLine } from "../phone/PhoneResult.tsx";

// The result where it will be used (0.5.8 unit 53c, plan § 5 C2 · E5 · A2; rules 6, 8; HC-05). On the run card:
//   · each result with its four facts side by side — 팀원이 끝났다고 함 / Workbench가 파일을 확인함 / 검토 단계가 봄 /
//     내가 열어 봄 — each with its own mark; the opened fact comes from the gateway when the person opened that revision
//     in its tab (there is no "내가 봄" button: opening the file IS the fact);
//   · the file name opens it where it will be used (its own tab: the Hangul editor for HWPX, Word for DOCX);
//   · only for a run whose 쓰임 is 남에게 넘김 · 바깥으로: per final result, the card 「이 결과로 넘긴다」 with its four lines;
//   · the hand-overs' basis counts (「확인 3 · 해석 2 · 아직 모름 1」).

/** The mark of one fact: its own shape per kind (never the same mark for an AI's / Workbench's fact and mine). */
export function FactMark({ fact }: { fact: ResultFact }) {
  return <span className="result-mark" aria-hidden="true" data-mark-kind={fact.kind} data-mark-state={fact.state} />;
}

export function ResultFacts({ facts }: { facts: ResultFact[] }) {
  return (
    <dl className="result-facts" data-result-facts="">
      {facts.map((fact) => (
        <div key={fact.kind} style={{ display: "contents" }}>
          <dt data-fact={fact.kind}><FactMark fact={fact} />{RESULT_FACT_LABEL[fact.kind]}</dt>
          <dd data-fact={fact.kind} data-fact-state={fact.state}>{fact.line}</dd>
        </div>
      ))}
    </dl>
  );
}

function HandOver({ result, busy, onPress, why }: { result: RunResult; busy: boolean; onPress: () => void; /** 54c: the phone's level does not allow it (the line said instead of the key). */ why?: string | null }) {
  const card = result.handOver!;
  return (
    <div className="result-handover" role="group" aria-label={HAND_OVER_LABEL} data-handover={result.path} data-handover-marked={card.marked ? "yes" : "no"}>
      <span className="result-handover-head">{card.headline}</span>
      <span className="result-handover-why">판단: {card.judgement} · 막으려는 것: {card.prevents}</span>
      <dl>
        <dt>끝난 것</dt><dd>{card.done}</dd>
        <dt>지금 멈춘 것</dt><dd>{card.stopped}</dd>
        <dt>고르면</dt><dd>{card.effect}</dd>
        <dt>그만두면</dt><dd>{card.kept}</dd>
      </dl>
      {card.marked ? null : why ? <span className="result-handover-keys team-muted" data-not-here-line="">{why}</span> : (
        <span className="result-handover-keys">
          <button type="button" className="button small" data-hand-over="" disabled={busy} onClick={onPress}>{busy ? "남기는 중…" : HAND_OVER_LABEL}</button>
        </span>
      )}
    </div>
  );
}

function useResults(api: Api, runId: string, version: number) {
  const [data, setData] = useState<RunResults | null>(null);
  const [bump, setBump] = useState(0);
  useEffect(() => {
    // 0.5.8 54c: a paired phone reads its projects' results too (GET …/results is on PHONE_ROUTES).
    if (typeof (api as Partial<Api>).request !== "function") return;
    let live = true;
    resultsApi(api).run(runId).then((next) => { if (live) setData(next); }, () => { if (live) setData(null); });
    return () => { live = false; };
  }, [api, runId, version, bump]);
  return { data, set: setData, reload: useCallback(() => setBump((n) => n + 1), []) };
}

/** On the run card: the results, their facts, the hand-over card (handed runs only) and the basis counts. */
export function RunResultsBlock({ api, state, runId, onOpenDocument }: { api: Api; state: State; runId: string; onOpenDocument: (artifactId: string) => void }) {
  const { data, set, reload } = useResults(api, runId, botsVersion(state.pkm));
  const command = usePhoneCommand(api);
  const [busy, setBusy] = useState<string | null>(null);
  const [line, setLine] = useState<string | null>(null);
  if (!data || (!data.results.length && !data.basis.length && !data.deliveryHeld)) return null;
  const press = (result: RunResult) => {
    setBusy(result.path); setLine(null);
    void resultsApi(api).handOver(runId, result.path, result.handOver!.revision).then(set, (reason) => { setLine(errorLine(reason)); reload(); }).finally(() => setBusy(null));
  };
  return (
    <div className="result-run" data-results-run={runId}>
      <span className="result-title">결과</span>
      {data.deliveryHeld && <p className="result-basis" role="status">Slack 채널의 수신 범위를 확인할 수 없어 파일 전달을 보류했습니다. 연결한 개인 DM의 안내에 ‘결과 받기’라고 답하면 파일을 받을 수 있습니다.</p>}
      {data.results.map((result) => (
        <div key={`${result.stepId}:${result.path}`} className="result-row" data-result={result.path} data-final={result.final ? "yes" : "no"}>
          <span className="result-head">
            {result.artifactId
              ? <button type="button" className="link small" data-result-open={result.path} onClick={() => onOpenDocument(result.artifactId!)} title="쓰일 꼴 그대로 탭에서 엽니다">{result.name}</button>
              : <span>{result.name}</span>}
            {result.revision ? <span className="result-made">{result.revision}판</span> : null}
            <span className="result-made">{result.seq}단계 「{result.role}」</span>
            {result.converted ? <span className="result-made" data-result-converted="">Workbench가 바꾼 파일 · {convertedToolWords(result.converted)}</span> : null}
            {result.final ? <span className="result-final">마지막 결과</span> : null}
          </span>
          {command.phone && result.artifactId ? <PhoneResultLine api={api} state={state} artifactId={result.artifactId} name={result.name} /> : null}
          {result.mobilePdf && !(data.deliveryHeld && result.mobilePdf.state === "pending") && <p className="result-basis">{result.mobilePdf.state === "failed"
            ? `휴대폰용 PDF 변환 실패 · ${result.mobilePdf.reason} 같은 메신저 대화에서 ‘PDF 다시’로 이 판의 변환을 다시 시도할 수 있습니다.`
            : result.mobilePdf.state === "pending" ? "휴대폰용 PDF 준비 중"
            : `${result.mobilePdf.state === "original" ? "원본 PDF" : "휴대폰용 PDF"} · 전체 ${result.mobilePdf.pages}쪽`}</p>}
          <ResultFacts facts={result.facts} />
          {result.handOver ? <HandOver result={result} busy={busy === result.path} onPress={() => press(result)} why={command.may("decide") ? null : command.why} /> : null}
        </div>
      ))}
      {data.basis.map((entry) => <p key={entry.stepId} className="result-basis" data-result-basis={entry.seq}>{entry.seq}단계 「{entry.role}」 인계 문서의 근거: {basisCountLine(entry.counts)}</p>)}
      {line ? <p className="team-line" role="alert">{line}</p> : null}
    </div>
  );
}

/** A criterion's 「열어 볼 것」: the document of the project at the plan's path, opened in its tab. */
export function CriterionOpen({ state, run, criterion, onOpenDocument }: { state: State; run: Pick<WorkflowRun, "workId">; criterion: DoneCriterion; onOpenDocument: (artifactId: string) => void }) {
  if (!criterion.opens) return null;
  const want = criterion.opens.replace(/\\/g, "/").replace(/^\.\//, "");
  const found: Artifact | undefined = Object.values(state.artifacts).find((artifact) => artifact.workId === run.workId && !artifact.removed && artifact.path.replace(/\\/g, "/").endsWith(`/${want}`));
  const name = want.split("/").at(-1) ?? want;
  return found
    ? <button type="button" className="link small result-open" data-criterion-open={criterion.id} title="이 기준은 이 파일을 열어 보면 압니다" onClick={() => onOpenDocument(found.id)}>열어 볼 것: {name}</button>
    : <span className="team-muted result-open" data-criterion-open={criterion.id}>열어 볼 것: {name}(아직 없음)</span>;
}
