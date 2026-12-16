import { afterEach, describe, expect, it, vi } from "vitest";
import { noticeSaid, noticesToSay, readNoticesSaid, writeNoticesSaid } from "./app-notices.ts";

const ALL = ["layout", "access", "vault"] as const;

describe("the app's standing notices (0.6.4: listed in 알림, said once in the bar)", () => {
  afterEach(() => { vi.unstubAllGlobals(); writeNoticesSaid([]); });

  it("says a notice when it appears, and remembers that it was said", () => {
    expect(noticesToSay([], ["vault"], ["vault"], ALL)).toEqual({ fresh: ["vault"], said: ["vault"] });
    expect(noticesToSay(["vault"], ["vault"], ["vault"], ALL)).toEqual({ fresh: [], said: ["vault"] });
    expect(noticesToSay(["vault"], ["access", "vault"], ["access", "vault"], ALL)).toEqual({ fresh: ["access"], said: ["vault", "access"] });
    expect(noticesToSay([], ["layout", "access", "vault"], ["layout", "access", "vault"], ALL).fresh).toEqual(["layout", "access", "vault"]);
  });

  it("does not say a standing notice again after a restart (the owner: 여전히 위에 가려서 뜨는데)", () => {
    // What was said before the app was closed is remembered; at the next start the secret store is still refused.
    const afterRestart = noticesToSay(["vault"], ["vault"], ["vault"], ALL);
    expect(afterRestart.fresh).toEqual([]);
    expect(afterRestart.said).toEqual(["vault"]);
  });

  it("forgets nothing before the app can tell: a start is not the notice going away", () => {
    // At a start nothing is shown yet and the secret store's state is not read: the remembered notice stays.
    const starting = noticesToSay(["vault", "access"], [], [], ["layout"]);
    expect(starting).toEqual({ fresh: [], said: ["access", "vault"] });
    // Then the state arrives and it is still refused: nothing is said.
    expect(noticesToSay(starting.said, ["access", "vault"], ["access", "vault"], ALL).fresh).toEqual([]);
  });

  it("does not say it again after a moment in which the screen held it back (a title being edited)", () => {
    const editing = noticesToSay(["vault"], [], ["vault"], ALL);
    expect(editing).toEqual({ fresh: [], said: ["vault"] });
    expect(noticesToSay(editing.said, ["vault"], ["vault"], ALL).fresh).toEqual([]);
    // A notice that first appears while the title is edited waits, and is said when the edit ends.
    const waiting = noticesToSay([], [], ["access"], ALL);
    expect(waiting).toEqual({ fresh: [], said: [] });
    expect(noticesToSay(waiting.said, ["access"], ["access"], ALL).fresh).toEqual(["access"]);
  });

  it("says it again only after its cause went away and came back", () => {
    const gone = noticesToSay(["vault"], [], [], ALL);
    expect(gone).toEqual({ fresh: [], said: [] });
    expect(noticesToSay(gone.said, ["vault"], ["vault"], ALL).fresh).toEqual(["vault"]);
  });

  it("keeps what was said across restarts, and still works where storage is refused", () => {
    const kept = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); } });
    writeNoticesSaid(["vault"]);
    expect([...kept.values()]).toEqual(['["vault"]']);
    expect(readNoticesSaid()).toEqual(["vault"]);
    // Something else under the key, or an id of a later version: read as nothing said.
    kept.set([...kept.keys()][0]!, '{"vault":true}');
    expect(readNoticesSaid()).toEqual([]);
    kept.set([...kept.keys()][0]!, '["vault","no-such-notice",3]');
    expect(readNoticesSaid()).toEqual(["vault"]);
    vi.stubGlobal("localStorage", { getItem: () => { throw new Error("refused"); }, setItem: () => { throw new Error("refused"); } });
    writeNoticesSaid(["access"]);
    // Within this run the notice is still said only once.
    expect(readNoticesSaid()).toEqual(["access"]);
  });

  it("the bar's one line names the notice and is an alert for a problem", () => {
    expect(noticeSaid(["vault"])).toEqual({ kind: "error", text: "비밀 보관함을 열지 못했습니다. 알림에서 확인하세요." });
    expect(noticeSaid(["access"])).toEqual({ kind: "info", text: "새 대화의 권한 기본값이 바뀌었습니다. 알림에서 확인하세요." });
    // A problem among several is what the line is about.
    expect(noticeSaid(["access", "layout"])).toEqual({ kind: "error", text: "화면 배치를 저장하지 못했습니다. 알림에서 확인하세요." });
  });
});
