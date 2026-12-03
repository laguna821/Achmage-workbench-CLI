import { useEffect, useState } from "react";
import { memberToolLines, type MemberToolReadiness, type Team } from "@workbench/contracts";
import type { Api } from "../api.ts";
import { errorLine, teamApi } from "./team-api.ts";

export function MemberToolStatus({ api, team }: { api: Api; team: Team }) {
  const [open, setOpen] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [rows, setRows] = useState<MemberToolReadiness[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    let current = true;
    setRows(null);
    setProblem(null);
    void teamApi(api).readiness(team.id).then(
      value => { if (current) setRows(value); },
      error => { if (current) setProblem(errorLine(error)); },
    );
    return () => { current = false; };
  }, [api, team.id, team.revision, open, refresh]);
  return <details className="team-tools" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>팀원 도구 연결</summary>
    {open && <>
      {problem ? <p role="alert">{problem}</p> : rows === null ? <p role="status">연결 확인 중…</p> : rows.map(row => {
        const member = team.members.find(entry => entry.id === row.memberId);
        if (!member) return null;
        return <section key={member.id}>
          <strong>{member.name}</strong>
          {memberToolLines(row).map(text => <div key={text}>{text}</div>)}
        </section>;
      })}
      <button type="button" className="link small" onClick={() => setRefresh(n => n + 1)}>다시 확인</button>
    </>}
  </details>;
}
