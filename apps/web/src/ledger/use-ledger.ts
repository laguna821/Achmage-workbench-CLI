import { useCallback, useEffect, useRef, useState } from "react";
import type { PersonLedger, WorkLedger } from "@workbench/contracts";
import type { Api } from "../api.ts";
import { ledgerApi } from "./ledger-api.ts";

// Reads of the ledger, again whenever `bots.changed` moves the counter in state (the gateway publishes it with
// `ledger: true` when a run ended or its outside row was answered). A gateway without the routes, a paired phone or a
// failed read shows nothing: the ledger is a record beside the work, never something that blocks a screen.

export type LedgerRead<T> = { data: T | null; set: (value: T) => void; reload: () => void };

function useLedgerRead<T>(api: Api | null, key: string | null, version: number, read: (api: Api) => Promise<T>): LedgerRead<T> {
  const [value, setValue] = useState<{ key: string | null; data: T | null }>({ key, data: null });
  const [bump, setBump] = useState(0);
  const readRef = useRef(read);
  readRef.current = read;
  useEffect(() => {
    if (!api || !key || api.isRemote || typeof (api as Partial<Api>).request !== "function") return;
    let live = true;
    readRef.current(api).then(
      (data) => { if (live) setValue({ key, data }); },
      () => { if (live) setValue((current) => (current.key === key ? current : { key, data: null })); },
    );
    return () => { live = false; };
  }, [api, key, version, bump]);
  const set = useCallback((data: T) => setValue({ key, data }), [key]);
  const reload = useCallback(() => setBump((n) => n + 1), []);
  return { data: value.key === key ? value.data : null, set, reload };
}

export const useRunLedger = (api: Api | null, runId: string | null, version: number) =>
  useLedgerRead<PersonLedger>(api, runId ? `run:${runId}` : null, version, (client) => ledgerApi(client).run(runId!));

export const useWorkLedger = (api: Api | null, workId: string | null, version: number) =>
  useLedgerRead<WorkLedger>(api, workId ? `work:${workId}` : null, version, (client) => ledgerApi(client).work(workId!));
