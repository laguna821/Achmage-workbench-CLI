import { useState } from "react";
import type { Team } from "@workbench/contracts";
import type { Api } from "../api.ts";
import { ConfirmDialog } from "../components/ConfirmDialog.tsx";
import { teamApi } from "./team-api.ts";

export const LOCAL_TEAM_ACCESS = "모든 팀원이 내 PC의 파일과 설치한 명령·스킬을 사용합니다. Claude와 Codex에는 설정된 개인 MCP도 연결됩니다. 보호 경로·외부 발송·실행 한도는 별도로 판정합니다.";

export function TeamControls({ api, team, onChange }: { api: Api; team: Team; onChange: () => void }) {
  const [choice, setChoice] = useState<"access" | "disband" | null>(null);
  const local = team.localAccess === true;
  const accessLabel = local ? "작전지도 범위로 변경" : "팀원 전체 접근으로 변경";
  const calls = teamApi(api);
  return (
    <span className="team-keys">
      <span className="team-muted">{local ? "내 PC 전체 접근" : "작전지도 범위"}</span>
      <button type="button" className="text-button small" onClick={() => setChoice("access")} disabled={team.state !== "active"}>{accessLabel}</button>
      <button type="button" className="text-button small" onClick={() => setChoice("disband")}>팀 해산</button>
      {choice === "access" && <ConfirmDialog title={accessLabel} confirmLabel={accessLabel} busyLabel="바꾸는 중…"
        lines={[local ? "다음 팀원 요청부터 작전지도의 허락 범위를 적용합니다." : LOCAL_TEAM_ACCESS, "권한만 바꿉니다. 멈춰 둔 일감은 직접 이어 갈 수 있습니다."]}
        onConfirm={async () => { await calls.access(team, !local); onChange(); }} onClose={() => setChoice(null)} />}
      {choice === "disband" && <ConfirmDialog title="팀을 해산할까요?" confirmLabel="팀 해산" busyLabel="해산하는 중…"
        lines={["팀원에게 더는 일을 보내지 않고, 허락 범위를 끄고, 팀원 대화의 예약을 멈춥니다.", "프로젝트, 노트, 작전지도, 업무일지, 팀원 대화는 그대로 남습니다."]}
        onConfirm={async () => { await calls.disband(team.id); onChange(); }} onClose={() => setChoice(null)} />}
    </span>
  );
}
