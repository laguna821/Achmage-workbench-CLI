import { useCallback, useEffect, useRef, useState } from "react";
import type { Api } from "../api.ts";
import { noRoute } from "./talk-api.ts";

// One read of a talk route, read again when `experts.changed` moves the experts' counter (a topic, a talk, the count of
// what was said first all change through that event). `off`: this gateway has no talk routes.

export type TalkRead<T> = { data: T | null; status: "loading" | "ready" | "error" | "off"; reload: () => void };

/** The counter the talk screens follow (state.ts counts `experts.changed` into `pkm.experts`). */
export const talkVersion = (pkm: Record<string, number>) => String(pkm.experts ?? 0);

export function useTalkRead<T>(api: Api | null, key: string | null, version: string, read: (api: Api) => Promise<T>): TalkRead<T> {
  const [value, setValue] = useState<{ key: string | null; data: T | null; status: TalkRead<T>["status"] }>({ key, data: null, status: "loading" });
  const [bump, setBump] = useState(0);
  const readRef = useRef(read);
  readRef.current = read;
  useEffect(() => {
    if (!api || !key) return;
    if (typeof (api as Partial<Api>).request !== "function") { setValue({ key, data: null, status: "off" }); return; }
    let live = true;
    readRef.current(api).then(
      (data) => { if (live) setValue({ key, data, status: "ready" }); },
      (error: unknown) => { if (live) setValue((current) => ({ key, data: current.key === key ? current.data : null, status: noRoute(error) ? "off" : "error" })); },
    );
    return () => { live = false; };
  }, [api, key, version, bump]);
  const reload = useCallback(() => setBump((count) => count + 1), []);
  const mine = value.key === key;
  return { data: mine ? value.data : null, status: mine ? value.status : "loading", reload };
}
