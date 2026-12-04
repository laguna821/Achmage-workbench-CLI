import { useState } from "react";
import type { Team } from "@workbench/contracts";
import type { Api } from "../api.ts";
import { ConfirmDialog } from "../components/ConfirmDialog.tsx";
import { teamApi } from "./team-api.ts";

export const LOCAL_TEAM_ACCESS = "팀원이 로컬 파일·명령, 설치한 스킬, 연결된 MCP와 프로젝트 웹 탭을 자동으로 사용합니다. 외부 발송, 보호 경로와 실행 한도에는 해당 규칙이 적용됩니다.";

type TeamControlProps = { api: Api; team: Team; onChange: () => void };

export function TeamAccessButton({ api, team, onChange, compact = false }: TeamControlProps & { compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const local = team.localAccess === true;
  const current = `팀 권한 · ${local ? "풀오토" : "작전지도"}`;
  if (api.isRemote) return <span className="team-muted" title="팀 권한은 PC에서 변경할 수 있습니다.">{current}</span>;
  const accessLabel = local ? "작전지도 범위로 변경" : "팀 풀오토로 변경";
  return <>
    <button type="button" className={compact ? "plain-select access-select" : "text-button small"} title={accessLabel}
      onClick={() => setOpen(true)} disabled={team.state !== "active"}>
      {compact ? current : accessLabel}
    </button>
    {open && <ConfirmDialog title={accessLabel} confirmLabel={accessLabel} busyLabel="바꾸는 중…"
      lines={[local ? "다음 팀원 요청부터 작전지도의 허락 범위를 적용합니다." : LOCAL_TEAM_ACCESS, "권한만 바꿉니다. 멈춰 둔 일감은 직접 이어 갈 수 있습니다."]}
      onConfirm={async () => { await teamApi(api).access(team, !local); onChange(); }} onClose={() => setOpen(false)} />}
  </>;
}

export function TeamControls({ api, team, onChange }: TeamControlProps) {
  const [disband, setDisband] = useState(false);
  return (
    <span className="team-keys">
      <span className="team-muted">{team.localAccess ? "팀 풀오토 · 내 PC 전체 접근" : "작전지도 범위"}</span>
      <TeamAccessButton api={api} team={team} onChange={onChange} />
      <button type="button" className="text-button small" onClick={() => setDisband(true)}>팀 해산</button>
      {disband && <ConfirmDialog title="팀을 해산할까요?" confirmLabel="팀 해산" busyLabel="해산하는 중…"
        lines={["팀원에게 더는 일을 보내지 않고, 허락 범위를 끄고, 팀원 대화의 예약을 멈춥니다.", "프로젝트, 노트, 작전지도, 업무일지, 팀원 대화는 그대로 남습니다."]}
        onConfirm={async () => { await teamApi(api).disband(team.id); onChange(); }} onClose={() => setDisband(false)} />}
    </span>
  );
}
