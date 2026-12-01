import { useEffect, useState } from "react";
import type { ProvisionOperation } from "@workbench/contracts";
import type { Api } from "../api.ts";
import { provisionRowState } from "../row-state.ts";
import { StateMark } from "../components/StateMark.tsx";
import { errorLine, teamApi } from "./team-api.ts";
import { useProvision } from "./use-team.ts";
import { PROVISION_STEP_WORD } from "./team-words.ts";

/**
 * After 「이 판으로 팀 만들기」: the making of the team as the gateway records it (생성 작업): each step done, being
 * done (with its line: "노트를 고치는 중이라 기다립니다"), not yet; or stopped for the person with its line and
 * 다시 시도. Read again on bots.changed, and every few seconds while it runs (a waiting step retries on a timer).
 */
export function ProvisionProgress({ api, provisionId, version, first, kind = "team" }: { api: Api; provisionId: string; version: number; first?: ProvisionOperation | null;
  /** 0.5.7 C4: making an expert (its words; the same steps' record). */
  kind?: "team" | "expert" }) {
  const what = kind === "expert" ? "전문가" : "팀";
  const whatObject = kind === "expert" ? "전문가를" : "팀을";
  const { data, status, error, reload } = useProvision(api, provisionId, version);
  const operation = data ?? first ?? null;
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  const running = operation?.state === "running";
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(reload, 3000);
    return () => window.clearInterval(timer);
  }, [running, reload]);
  if (!operation) return <p className="team-quiet-line" role="status">{status === "error" ? error : `${whatObject} 만드는 과정을 읽는 중입니다.`}</p>;
  const retry = () => {
    setBusy(true); setLine(null);
    void teamApi(api).retryProvision(provisionId).then(() => reload(), (reason) => setLine(errorLine(reason))).finally(() => setBusy(false));
  };
  return (
    <section className="team-provision" aria-label={`${what} 만들기 진행`}>
      <h3 className="team-sub">
        {operation.state === "completed" ? `${whatObject} 만들었습니다` : operation.state === "needs_person" ? `${what} 만들기가 멈췄습니다` : operation.state === "failed" ? `${whatObject} 만들지 못했습니다` : `${whatObject} 만드는 중`}
      </h3>
      <ol className="team-provision-steps">
        {operation.steps.map((step) => {
          const mark = provisionRowState(step.state);
          return (
            <li key={step.name} data-step={step.name} data-state={step.state}>
              <StateMark state={mark} size={15} />
              <span className="team-provision-name">{PROVISION_STEP_WORD[step.name]}</span>
              <span className={`row-state tone-${mark.tone}`}>{mark.word}</span>
              {step.detail ? <span className="team-provision-detail">{step.detail}</span> : null}
            </li>
          );
        })}
      </ol>
      {operation.state === "needs_person" || operation.state === "failed" ? (
        <div className="team-provision-stop" role="alert">
          <p>{operation.problem ?? "사람이 확인해야 하는 곳에서 멈췄습니다."}</p>
          <button type="button" className="button small" disabled={busy} aria-busy={busy || undefined} onClick={retry}>{busy ? "다시 시도하는 중…" : "다시 시도"}</button>
        </div>
      ) : null}
      {operation.state === "completed" ? <p className="team-quiet-line">{kind === "expert" ? "전문가는 왼쪽 목록의 「전문가」에 있습니다. 예약은 전문가 화면에서 켭니다." : "팀원은 왼쪽 목록의 팀에, 일감은 프로젝트 화면에 있습니다."}</p> : null}
      {line ? <p className="team-line" role="alert">{line}</p> : null}
    </section>
  );
}
