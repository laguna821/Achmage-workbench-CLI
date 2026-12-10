import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DRAW_ENGINE_DEFAULT, type DrawEngineSetting, type Provider, type ModelDefault, type PersonalAnswer, type PersonalChoice, type PersonalEngineChoice, type PersonalPicks } from "@workbench/contracts";
import { writeAtomic } from "./atomic-write.ts";

/**
 * Engine choices the person makes in 설정 (AI 엔진, 연결) that the gateway itself applies (engine-prefs.json in the
 * data folder). The person's own MCP servers, account connectors and hooks (0.6.2 C): the one-time question's answer
 * and, per engine, whether they load at all, whether hooks do, and which servers are switched off. Off unless the
 * person says so (the owner, 2026-11-16: the public build loads none of them by default).
 *
 * The file keeps 0.5.3's `personalTools` booleans next to the new `personal` record, written from it: a file of an
 * earlier build is read as it was (a switch that was on stays on, and is not asked about), and an earlier build
 * reading this file still finds the switch it knows.
 */
export class EnginePrefs {
  private readonly file: string;
  private value: { personal: PersonalChoice; gemini?: GeminiSettings; modelDefaults?: Partial<Record<Provider, ModelDefault>>; drawEngine?: DrawEngineSetting };
  constructor(dataDir: string) {
    this.file = join(dataDir, "engine-prefs.json");
    this.value = { personal: emptyChoice() };
    try {
      const read = JSON.parse(readFileSync(this.file, "utf8")) as { personalTools?: Record<string, unknown>; personal?: unknown; gemini?: Record<string, unknown>; modelDefaults?: Record<string, ModelDefault>; drawEngine?: unknown };
      this.value.personal = parsePersonal(read.personal, read.personalTools);
      for (const provider of ["claude", "codex", "gemini"] as const) {
        const value = read.modelDefaults?.[provider];
        if (value && typeof value.model === "string" && value.model && (value.effort === null || typeof value.effort === "string")) {
          (this.value.modelDefaults ??= {})[provider] = { model: value.model, effort: value.effort };
        }
      }
      if (read.gemini && typeof read.gemini === "object") this.value.gemini = parseGemini(read.gemini);
      if (read.drawEngine && typeof read.drawEngine === "object") this.value.drawEngine = parseDrawEngine(read.drawEngine as Record<string, unknown>);
    } catch { /* Not set yet: every switch off. */ }
  }
  private save() {
    const personal = this.value.personal;
    // 0.5.3's switch, as an earlier build reads it: true only where this build loads everything of the person's (an
    // earlier build knows no lists, so a narrowed choice must read as off there, never as "all").
    const all = (engine: PersonalEngineChoice) => engine.on && !engine.only && !engine.off.length;
    const personalTools = { claude: all(personal.engines.claude), codex: all(personal.engines.codex) };
    writeAtomic(this.file, JSON.stringify({ personalTools, ...this.value }, null, 2));
  }
  /** 설정 › AI 엔진 › Gemini: the opt-in (subscription login only, through agy's own sign-in; off until the person agrees). */
  gemini(): GeminiSettings { return this.value.gemini ?? { ...GEMINI_DEFAULT }; }
  setGemini(patch: Record<string, unknown>) {
    this.value = { ...this.value, gemini: parseGemini({ ...this.gemini(), ...patch }) };
    this.save();
    return this.gemini();
  }
  /** 0.6.3 G3: 설정 › AI 엔진 › 그림을 그릴 엔진 — the common value and each engine's (auto / common until the person sets one). */
  drawEngine(): DrawEngineSetting { return { ...DRAW_ENGINE_DEFAULT, ...this.value.drawEngine }; }
  setDrawEngine(patch: Record<string, unknown>): DrawEngineSetting {
    this.value = { ...this.value, drawEngine: parseDrawEngine({ ...this.drawEngine(), ...patch }) };
    this.save();
    return this.drawEngine();
  }
  modelDefault(provider: Provider): ModelDefault | null { return this.value.modelDefaults?.[provider] ?? null; }
  setModelDefault(provider: Provider, choice: ModelDefault | null) {
    const modelDefaults = { ...this.value.modelDefaults };
    if (choice) modelDefaults[provider] = choice;
    else delete modelDefaults[provider];
    this.value = { ...this.value, modelDefaults };
    this.save();
  }

  // ── The person's own tools (0.6.2 C) ──────────────────────────────────────────────────────────

  /** The whole record: the answer and every engine's choice (a copy). */
  personal(): PersonalChoice { return structuredClone(this.value.personal); }
  /** One engine's choice (a copy). */
  personalFor(provider: Provider): PersonalEngineChoice { return structuredClone(this.value.personal.engines[provider]); }
  /** "내 MCP 서버와 훅 불러오기" as 0.5.3 knew it: whether this engine loads the person's own tools at all. */
  personalTools(provider: Provider) { return this.value.personal.engines[provider].on; }
  /**
   * 0.5.3's switch (설정 › AI 엔진): on loads the engine's tools again as the person last chose them (the hooks choice and
   * an "only these" list are kept; an engine never narrowed loads everything but its off list); off loads none. Either
   * way it counts as an answer: the question is not asked any more.
   */
  setPersonalTools(provider: Provider, on: boolean) {
    this.update((personal) => {
      personal.engines[provider] = { ...personal.engines[provider], on };
      if (personal.answer === null) { personal.answer = on ? "pick" : "later"; personal.answeredAt = Date.now(); }
    });
  }
  /**
   * The answer to the one-time question (C). 예: every engine loads everything (hooks too). 나중에: nothing, as before.
   * 고르기: ONLY what `picks` keeps loads (fail-closed: a name nobody listed stays off); every other name in `names`
   * (what the list showed, per engine) is recorded as off too, for the screen.
   */
  answerPersonal(answer: PersonalAnswer, names: Partial<Record<Provider, string[]>> = {}, picks: PersonalPicks = {}) {
    this.update((personal) => {
      personal.answer = answer;
      personal.answeredAt = Date.now();
      for (const provider of PROVIDERS) {
        const shown = clean(names[provider] ?? []);
        const engine = personal.engines[provider];
        if (answer === "later") personal.engines[provider] = { on: false, hooks: engine.hooks, off: [], only: null };
        else if (answer === "yes") personal.engines[provider] = { on: true, hooks: provider !== "gemini", off: [], only: null };
        else {
          const pick = picks[provider];
          const kept = clean(pick?.servers ?? []);
          const hooks = provider !== "gemini" && pick?.hooks === true;
          personal.engines[provider] = { on: kept.length > 0 || hooks, hooks, off: shown.filter((name) => !kept.includes(name)), only: kept };
        }
        personal.known = clean([...personal.known, ...shown]);
      }
    });
  }
  /**
   * One server on or off for one engine (설정 › 연결, or a server just added). Switching a server on while the engine loads
   * nothing turns the engine on with ONLY that server (fail-closed; hooks stay off) — never the rest the screen does or
   * does not list. On an engine that keeps a list, the name joins or leaves it; on one that loads all, it leaves or
   * joins the off list. `others`: what the screen showed for that engine (recorded as off, for the screen).
   */
  setServer(provider: Provider, name: string, on: boolean, others: string[] = []) {
    const [server] = clean([name]);
    if (!server) return;
    this.update((personal) => {
      const engine = personal.engines[provider];
      if (on) {
        if (!engine.on) Object.assign(engine, { on: true, hooks: false, only: [server], off: clean(others).filter((other) => other !== server) });
        else {
          if (engine.only) engine.only = clean([...engine.only, server]);
          engine.off = engine.off.filter((other) => other !== server);
        }
      } else {
        engine.off = clean([...engine.off, server]);
        if (engine.only) {
          engine.only = engine.only.filter((other) => other !== server);
          if (!engine.only.length && !engine.hooks) engine.on = false;
        }
      }
      if (personal.answer === null) { personal.answer = "pick"; personal.answeredAt = Date.now(); }
      personal.known = clean([...personal.known, server, ...others]);
    });
  }
  /**
   * Hooks on or off for one engine (Claude, Codex). Never turns a server on: hooks on an engine that loads nothing means
   * hooks only (an empty "only these" list, so no MCP server starts).
   */
  setHooks(provider: Provider, on: boolean) {
    if (provider === "gemini") return;
    this.update((personal) => {
      const engine = personal.engines[provider];
      engine.hooks = on;
      if (on && !engine.on) Object.assign(engine, { on: true, only: [] });
      if (!on && engine.on && engine.only && !engine.only.length) engine.on = false;
      if (personal.answer === null) { personal.answer = "pick"; personal.answeredAt = Date.now(); }
    });
  }
  /**
   * For an engine that keeps a list: names seen since (not kept) are recorded as off, so a deny list stays complete
   * (security review M1). An engine that loads everything (예) is left as it is: a new name loads there by its choice.
   */
  addOff(provider: Provider, names: string[]) {
    const engine = this.value.personal.engines[provider];
    if (!engine.only) return;
    const kept = engine.only;
    const add = clean(names).filter((name) => !engine.off.includes(name) && !kept.includes(name));
    if (!add.length) return;
    this.update((personal) => { personal.engines[provider].off = clean([...personal.engines[provider].off, ...add]); });
  }
  /** Names seen in a choice, so they stop showing as new. */
  noteKnown(names: string[]) {
    const next = clean([...this.value.personal.known, ...names]);
    if (next.length === this.value.personal.known.length) return;
    this.update((personal) => { personal.known = next; });
  }
  private update(change: (personal: PersonalChoice) => void) {
    const personal = structuredClone(this.value.personal);
    change(personal);
    this.value = { ...this.value, personal: parsePersonal(personal) };
    this.save();
  }
}

const PROVIDERS = ["claude", "codex", "gemini"] as const satisfies readonly Provider[];
/** A server name as an engine names it: printable, at most 200 characters, never a control character. */
const NAME = /^[^\u0000-\u001f\u007f]{1,200}$/;
const clean = (names: unknown[]) => [...new Set(names.filter((name): name is string => typeof name === "string" && NAME.test(name)))].slice(0, 500);
/** An engine nobody chose for: nothing loads; its hooks follow the engine (0.5.3's "…와 훅") until the person unchecks them. */
const offEngine = (provider: Provider): PersonalEngineChoice => ({ on: false, hooks: provider !== "gemini", off: [], only: null });
export const emptyChoice = (): PersonalChoice => ({ answer: null, answeredAt: null, engines: { claude: offEngine("claude"), codex: offEngine("codex"), gemini: offEngine("gemini") }, known: [] });

/**
 * The stored record, or 0.5.3's booleans when there is none: an engine whose switch was on loads its servers and
 * hooks as before (and the question is not asked — `ask` is false while any engine is on). Anything malformed is off.
 */
export function parsePersonal(value: unknown, legacy?: Record<string, unknown>): PersonalChoice {
  const choice = emptyChoice();
  const stored = value && typeof value === "object" ? value as Record<string, unknown> : null;
  if (!stored) {
    for (const provider of ["claude", "codex"] as const) if (legacy?.[provider] === true) choice.engines[provider] = { on: true, hooks: true, off: [], only: null };
    return choice;
  }
  choice.answer = stored.answer === "yes" || stored.answer === "pick" || stored.answer === "later" ? stored.answer : null;
  choice.answeredAt = choice.answer && typeof stored.answeredAt === "number" && Number.isFinite(stored.answeredAt) ? stored.answeredAt : null;
  const engines = stored.engines && typeof stored.engines === "object" ? stored.engines as Record<string, unknown> : {};
  for (const provider of PROVIDERS) {
    const engine = engines[provider] && typeof engines[provider] === "object" ? engines[provider] as Record<string, unknown> : {};
    choice.engines[provider] = {
      on: engine.on === true,
      // Not stored (an engine missing from the record): as an engine nobody chose for.
      hooks: provider !== "gemini" && (engine.hooks === undefined ? true : engine.hooks === true),
      off: clean(Array.isArray(engine.off) ? engine.off : []),
      only: Array.isArray(engine.only) ? clean(engine.only) : null,
    };
  }
  choice.known = clean(Array.isArray(stored.known) ? stored.known : []);
  return choice;
}

/**
 * `googleOptIn`: the one-time acknowledgement (off until the person agrees). `unattended` (0.5.7): "예약 · 자동 실행 ·
 * 다른 대화가 넘기는 일에도 쓰기" — on unless the person switched it off (provider-policy.ts).
 */
export type GeminiSettings = { googleOptIn: boolean; unattended: boolean };
const GEMINI_DEFAULT: GeminiSettings = { googleOptIn: false, unattended: true };

/** 0.6.3 G3: the drawing engine setting, each value checked (anything else falls back to auto / common). */
function parseDrawEngine(value: Record<string, unknown>): DrawEngineSetting {
  const engine = (raw: unknown, fallback: "auto" | "common") => (raw === "gemini" || raw === "codex" ? raw : fallback);
  return { common: engine(value.common, "auto") as DrawEngineSetting["common"], claude: engine(value.claude, "common") as DrawEngineSetting["claude"], codex: engine(value.codex, "common") as DrawEngineSetting["codex"], gemini: engine(value.gemini, "common") as DrawEngineSetting["gemini"] };
}
/** The opt-in and the switch are kept: an API-key or Enterprise choice stored before the owner's 2026-11-21 decision is dropped. */
function parseGemini(value: Record<string, unknown>): GeminiSettings {
  return { googleOptIn: value.googleOptIn === true, unattended: value.unattended !== false };
}
