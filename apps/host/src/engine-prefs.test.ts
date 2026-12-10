import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { EnginePrefs } from "./engine-prefs.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const folder = (name: string) => { const dir = mkdtempSync(join(tmpdir(), name)); dirs.push(dir); return dir; };
const stored = (dir: string) => JSON.parse(readFileSync(join(dir, "engine-prefs.json"), "utf8"));

it("'내 MCP 서버와 훅 불러오기' is off for both engines until switched on, and is kept across starts", () => {
  const dir = folder("wb-engine-prefs-");
  const prefs = new EnginePrefs(dir);
  expect([prefs.personalTools("claude"), prefs.personalTools("codex")]).toEqual([false, false]);
  prefs.setPersonalTools("claude", true);
  expect(new EnginePrefs(dir).personalTools("claude")).toBe(true);
  expect(new EnginePrefs(dir).personalTools("codex")).toBe(false);
  prefs.setPersonalTools("claude", false);
  expect(new EnginePrefs(dir).personalTools("claude")).toBe(false);
  // 0.6.2: the file keeps 0.5.3's booleans (an earlier build reads them) beside the new record (changed on purpose:
  // the record of the one-time question and the per-server choices is written too).
  expect(stored(dir).personalTools).toEqual({ claude: false, codex: false });
  expect(stored(dir).personal.engines.claude).toEqual({ on: false, hooks: true, off: [], only: null });
});

it("restores each engine's own model and effort and can return to its recommendation", () => {
  const dir = folder("wb-model-default-");
  const prefs = new EnginePrefs(dir);
  prefs.setModelDefault("codex", { model: "codex-example", effort: "high" });
  expect(new EnginePrefs(dir).modelDefault("codex")).toEqual({ model: "codex-example", effort: "high" });
  expect(prefs.modelDefault("gemini")).toBeNull();
  prefs.setModelDefault("codex", null);
  expect(new EnginePrefs(dir).modelDefault("codex")).toBeNull();
});

// ── 0.6.2 C: the one-time question ────────────────────────────────────────────────────────────────────

it("a file of 0.6.1 with the switch on keeps it on, servers and hooks, and is not asked about; one with it off stays off", () => {
  const dir = folder("wb-prefs-legacy-");
  writeFileSync(join(dir, "engine-prefs.json"), JSON.stringify({ personalTools: { claude: true, codex: false }, gemini: { googleOptIn: true, unattended: false } }));
  const prefs = new EnginePrefs(dir);
  expect(prefs.personal()).toEqual({
    answer: null, answeredAt: null, known: [],
    engines: { claude: { on: true, hooks: true, off: [], only: null }, codex: { on: false, hooks: true, off: [], only: null }, gemini: { on: false, hooks: false, off: [], only: null } },
  });
  expect(prefs.gemini()).toEqual({ googleOptIn: true, unattended: false });
  // Writing anything keeps the switch that was on (migration never loses an "on").
  prefs.setModelDefault("claude", { model: "opus", effort: null });
  const again = new EnginePrefs(dir);
  expect(again.personalTools("claude")).toBe(true);
  expect(stored(dir).personalTools).toEqual({ claude: true, codex: false });
});

it("예 loads everything on every engine; 나중에 loads nothing; both are kept as the answer with its time", () => {
  const dir = folder("wb-prefs-answer-");
  const prefs = new EnginePrefs(dir);
  prefs.answerPersonal("yes", { claude: ["achmage", "claude.ai Notion"], codex: ["achmage"], gemini: ["achmage"] });
  const yes = new EnginePrefs(dir).personal();
  expect(yes.answer).toBe("yes");
  expect(typeof yes.answeredAt).toBe("number");
  expect(yes.engines).toEqual({ claude: { on: true, hooks: true, off: [], only: null }, codex: { on: true, hooks: true, off: [], only: null }, gemini: { on: true, hooks: false, off: [], only: null } });
  expect(yes.known).toEqual(["achmage", "claude.ai Notion"]);
  prefs.answerPersonal("later");
  const later = new EnginePrefs(dir).personal();
  expect(later.answer).toBe("later");
  expect(Object.values(later.engines).every((engine) => !engine.on && engine.off.length === 0 && engine.only === null)).toBe(true);
  expect(stored(dir).personalTools).toEqual({ claude: false, codex: false });
});

it("고르기 keeps exactly what stays checked (fail-closed) and records every other name the list showed as off; hooks by their own box", () => {
  const dir = folder("wb-prefs-pick-");
  const prefs = new EnginePrefs(dir);
  prefs.answerPersonal("pick",
    { claude: ["achmage", "lightpanda", "claude.ai Notion", "plugin:github:github"], codex: ["achmage", "lightpanda"], gemini: ["achmage", "lightpanda"] },
    { claude: { servers: ["achmage", "claude.ai Notion"], hooks: false }, codex: { servers: [], hooks: true }, gemini: { servers: [] } });
  const choice = new EnginePrefs(dir).personal();
  expect(choice.answer).toBe("pick");
  expect(choice.engines.claude).toEqual({ on: true, hooks: false, off: ["lightpanda", "plugin:github:github"], only: ["achmage", "claude.ai Notion"] });
  // Codex: no server kept but its hooks: on with an empty list (hooks only, no server starts).
  expect(choice.engines.codex).toEqual({ on: true, hooks: true, off: ["achmage", "lightpanda"], only: [] });
  // Gemini: nothing kept — it loads nothing of the person's.
  expect(choice.engines.gemini).toEqual({ on: false, hooks: false, off: ["achmage", "lightpanda"], only: [] });
  // An earlier build reads a narrowed engine as off, never as "everything".
  expect(stored(dir).personalTools).toEqual({ claude: false, codex: false });
});

it("security review M1: after 나중에, one server switched on turns on ONLY that server — never names the screen did not show", () => {
  const dir = folder("wb-prefs-server-");
  const prefs = new EnginePrefs(dir);
  prefs.answerPersonal("later");
  prefs.setServer("codex", "achmage", true, ["achmage", "lightpanda", "node_repl"]);
  expect(new EnginePrefs(dir).personalFor("codex")).toEqual({ on: true, hooks: false, off: ["lightpanda", "node_repl"], only: ["achmage"] });
  prefs.setServer("codex", "lightpanda", true);
  expect(new EnginePrefs(dir).personalFor("codex")).toEqual({ on: true, hooks: false, off: ["node_repl"], only: ["achmage", "lightpanda"] });
  prefs.setServer("codex", "achmage", false);
  expect(new EnginePrefs(dir).personalFor("codex")).toEqual({ on: true, hooks: false, off: ["node_repl", "achmage"], only: ["lightpanda"] });
  // The last kept server off, no hooks: the engine loads nothing again.
  prefs.setServer("codex", "lightpanda", false);
  expect(new EnginePrefs(dir).personalFor("codex")).toMatchObject({ on: false, only: [] });
  // A switch before any answer counts as one (the question is not asked again).
  const fresh = new EnginePrefs(folder("wb-prefs-server-2-"));
  fresh.setServer("claude", "achmage", false);
  expect(fresh.personal().answer).toBe("pick");
});

it("security review M1: hooks on never turns a server on (hooks only); the engine switch keeps the hooks choice and a kept list", () => {
  const dir = folder("wb-prefs-hooks-");
  const prefs = new EnginePrefs(dir);
  prefs.answerPersonal("later");
  prefs.setHooks("claude", true);
  expect(new EnginePrefs(dir).personalFor("claude")).toEqual({ on: true, hooks: true, off: [], only: [] });
  prefs.setHooks("claude", false);
  expect(new EnginePrefs(dir).personalFor("claude")).toEqual({ on: false, hooks: false, off: [], only: [] });
  // 0.5.3's engine switch off and on again: hooks stay as the person left them (unchecked), the list stays.
  prefs.setServer("claude", "achmage", true, ["achmage", "lightpanda"]);
  prefs.setPersonalTools("claude", false);
  prefs.setPersonalTools("claude", true);
  expect(new EnginePrefs(dir).personalFor("claude")).toEqual({ on: true, hooks: false, off: ["lightpanda"], only: ["achmage"] });
  // An engine never narrowed: the switch loads everything but its off list, with the stored hooks choice.
  const other = new EnginePrefs(folder("wb-prefs-hooks-2-"));
  other.answerPersonal("yes");
  other.setHooks("codex", false);
  other.setPersonalTools("codex", false);
  other.setPersonalTools("codex", true);
  expect(other.personalFor("codex")).toEqual({ on: true, hooks: false, off: [], only: null });
});

it("names first seen later are recorded as off for an engine that keeps a list (not for one that loads everything)", () => {
  const dir = folder("wb-prefs-addoff-");
  const prefs = new EnginePrefs(dir);
  prefs.setServer("claude", "claude.ai Gmail", true, ["claude.ai Gmail", "achmage"]);
  prefs.addOff("claude", ["claude.ai Gmail", "achmage", "plugin:new:one"]);
  expect(new EnginePrefs(dir).personalFor("claude")).toEqual({ on: true, hooks: false, off: ["achmage", "plugin:new:one"], only: ["claude.ai Gmail"] });
  prefs.answerPersonal("yes");
  prefs.addOff("claude", ["plugin:new:two"]);
  expect(new EnginePrefs(dir).personalFor("claude")).toEqual({ on: true, hooks: true, off: [], only: null });
});

it("anything malformed in the file is read as off, and names are kept only when they are printable", () => {
  const dir = folder("wb-prefs-bad-");
  writeFileSync(join(dir, "engine-prefs.json"), JSON.stringify({
    personalTools: { claude: true },
    personal: { answer: "maybe", engines: { claude: { on: "yes", hooks: 1, off: ["ok", 3, "bad\u0007name", "x".repeat(300)] }, gemini: { on: true, hooks: true } } },
  }));
  const choice = new EnginePrefs(dir).personal();
  // The new record wins over 0.5.3's booleans once it exists.
  expect(choice.answer).toBeNull();
  expect(choice.engines.claude).toEqual({ on: false, hooks: false, off: ["ok"], only: null });
  // Gemini has no hooks to load.
  expect(choice.engines.gemini).toEqual({ on: true, hooks: false, off: [], only: null });
});

it("keeps 그림을 그릴 엔진 (0.6.3 G3): auto by default, bad values ignored, kept across starts", () => {
  const dir = folder("wb-engine-prefs-draw-");
  const prefs = new EnginePrefs(dir);
  expect(prefs.drawEngine()).toEqual({ common: "auto", claude: "common", codex: "common", gemini: "common" });
  expect(prefs.setDrawEngine({ common: "gemini", codex: "codex", claude: "nano", gemini: 3 })).toEqual({ common: "gemini", claude: "common", codex: "codex", gemini: "common" });
  expect(new EnginePrefs(dir).drawEngine()).toEqual({ common: "gemini", claude: "common", codex: "codex", gemini: "common" });
  expect(prefs.setDrawEngine({ common: "everyone" }).common).toBe("auto");
  // The earlier switches are untouched.
  expect(stored(dir).personalTools).toEqual({ claude: false, codex: false });
});
