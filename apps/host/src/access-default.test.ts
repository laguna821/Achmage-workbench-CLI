import { describe, expect, it } from "vitest";
import { migrateAccessDefault } from "./access-default.ts";

// 0.6.4: 전체 접근 became the default. The step that moves a profile from the old fallback (자동) to the new one.

describe("the access default's one-time move (0.6.4)", () => {
  it("drops a remembered 자동, keeps 묻기 and 전체 접근, and leaves a notice for a profile that existed", () => {
    const moved = migrateAccessDefault({ theme: "dark", access: { claude: "auto", codex: "ask", gemini: "full" } });
    expect(moved.changed).toBe(true);
    expect(moved.prefs).toEqual({ theme: "dark", access: { codex: "ask", gemini: "full" }, accessDefaultVersion: 1, accessNotice: "0.6.4" });
  });

  it("runs once", () => {
    const first = migrateAccessDefault({ access: { claude: "auto" } });
    const second = migrateAccessDefault(first.prefs);
    expect(second.changed).toBe(false);
    expect(second.prefs).toEqual(first.prefs);
    // A 자동 picked after the move is the person's choice and stays.
    expect(migrateAccessDefault({ access: { claude: "auto" }, accessDefaultVersion: 1 }).prefs.access).toEqual({ claude: "auto" });
  });

  it("a first run gets the version and no notice; a profile with nothing remembered gets the notice too", () => {
    expect(migrateAccessDefault({}, { firstRun: true })).toEqual({ prefs: { accessDefaultVersion: 1 }, changed: true });
    expect(migrateAccessDefault({ theme: "light" }).prefs).toEqual({ theme: "light", accessDefaultVersion: 1, accessNotice: "0.6.4" });
  });

  it("leaves what it does not understand alone", () => {
    expect(migrateAccessDefault({ access: "broken" }).prefs).toEqual({ access: "broken", accessDefaultVersion: 1, accessNotice: "0.6.4" });
    expect(migrateAccessDefault({ access: { claude: "bogus", codex: "auto" } }).prefs.access).toEqual({ claude: "bogus" });
  });
});
