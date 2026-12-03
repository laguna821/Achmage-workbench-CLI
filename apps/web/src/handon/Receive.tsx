import { useEffect, useState } from "react";
import type { Received } from "@workbench/contracts";
import type { Api } from "../api.ts";
import { ImportSheet } from "./ImportSheet.tsx";
import { handonApi } from "./handon-api.ts";
import "./handon.css";

// Where a person takes in what was handed to them (0.5.8 unit 55b, E2): one key 「건네받은 묶음 들이기」 in the 전문가 menu,
// and the teams received but not approved yet (one key each back to their approval). PC only.

export function ReceiveKeys({ api, onOpenWork, onToast }: { api: Api; onOpenWork?: (workId: string) => void; onToast?: (line: string) => void }) {
  const [open, setOpen] = useState<{ resume: Received | null } | null>(null);
  const [waiting, setWaiting] = useState<Received[]>([]);
  useEffect(() => {
    let live = true;
    handonApi(api).received().then((list) => { if (live) setWaiting(list.filter((entry) => entry.kind === "team" && entry.state === "received")); }, () => undefined);
    return () => { live = false; };
  }, [api, open]);
  if (api.isRemote) return null;
  return (
    <div className="handon-receive" data-handon-receive="">
      <button type="button" className="button small" data-import-open="" onClick={() => setOpen({ resume: null })}>건네받은 묶음 들이기</button>
      {waiting.map((entry) => <button key={entry.id} type="button" className="link small" data-import-resume={entry.id} onClick={() => setOpen({ resume: entry })}>「{entry.title}」 승인 기다림</button>)}
      {open ? <ImportSheet api={api} resume={open.resume} onClose={() => setOpen(null)} onOpenWork={onOpenWork} onToast={onToast} /> : null}
    </div>
  );
}
