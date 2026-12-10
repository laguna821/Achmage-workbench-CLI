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
  expect(stored(dir).personal.engines.claude).toEqual({ on: false, hooks: true, off: [] });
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
    engines: { claude: { on: true, hooks: true, off: [] }, codex: { on: false, hooks: false, off: [] }, gemini: { on: false, hooks: false, off: [] } },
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
  expect(yes.engines).toEqual({ claude: { on: true, hooks: true, off: [] }, codex: { on: true, hooks: true, off: [] }, gemini: { on: true, hooks: false, off: [] } });
  expect(yes.known).toEqual(["achmage", "claude.ai Notion"]);
  prefs.answerPersonal("later");
  const later = new EnginePrefs(dir).personal();
  expect(later.answer).toBe("later");
  expect(Object.values(later.engines).every((engine) => !engine.on && !engine.hooks && engine.off.length === 0)).toBe(true);
  expect(stored(dir).personalTools).toEqual({ claude: false, codex: false });
});

it("고르기 keeps what stays checked and switches off every other name the list showed; hooks by their own box", () => {
  const dir = folder("wb-prefs-pick-");
  const prefs = new EnginePrefs(dir);
  prefs.answerPersonal("pick",
    { claude: ["achmage", "lightpanda", "claude.ai Notion", "plugin:github:github"], codex: ["achmage", "lightpanda"], gemini: ["achmage", "lightpanda"] },
    { claude: { servers: ["achmage", "claude.ai Notion"], hooks: false }, codex: { servers: [], hooks: true }, gemini: { servers: [] } });
  const choice = new EnginePrefs(dir).personal();
  expect(choice.answer).toBe("pick");
  expect(choice.engines.claude).toEqual({ on: true, hooks: false, off: ["lightpanda", "plugin:github:github"] });
  // Codex: no server kept but its hooks: on (hooks load), both servers off.
  expect(choice.engines.codex).toEqual({ on: true, hooks: true, off: ["achmage", "lightpanda"] });
  // Gemini: nothing kept — it loads nothing of the person's.
  expect(choice.engines.gemini).toEqual({ on: false, hooks: false, off: ["achmage", "lightpanda"] });
});

it("one server switched on while its engine loads nothing turns on only that server; switched off it joins the off list", () => {
  const dir = folder("wb-prefs-server-");
  const prefs = new EnginePrefs(dir);
  prefs.answerPersonal("later");
  prefs.setServer("codex", "achmage", true, ["achmage", "lightpanda", "node_repl"]);
  expect(new EnginePrefs(dir).personalFor("codex")).toEqual({ on: true, hooks: false, off: ["lightpanda", "node_repl"] });
  prefs.setServer("codex", "achmage", false);
  expect(new EnginePrefs(dir).personalFor("codex").off).toEqual(["lightpanda", "node_repl", "achmage"]);
  prefs.setServer("codex", "lightpanda", true);
  expect(new EnginePrefs(dir).personalFor("codex").off).toEqual(["node_repl", "achmage"]);
  // Hooks have their own switch; turning them on turns the engine on.
  prefs.setHooks("claude", true);
  expect(new EnginePrefs(dir).personalFor("claude")).toEqual({ on: true, hooks: true, off: [] });
  // A switch before any answer counts as one (the question is not asked again).
  const fresh = new EnginePrefs(folder("wb-prefs-server-2-"));
  fresh.setServer("claude", "achmage", false);
  expect(fresh.personal().answer).toBe("pick");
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
  expect(choice.engines.claude).toEqual({ on: false, hooks: false, off: ["ok"] });
  // Gemini has no hooks to load.
  expect(choice.engines.gemini).toEqual({ on: true, hooks: false, off: [] });
});
