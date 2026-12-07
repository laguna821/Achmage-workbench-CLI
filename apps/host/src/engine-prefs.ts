import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Provider, ModelDefault } from "@workbench/contracts";
import { writeAtomic } from "./atomic-write.ts";

/**
 * Engine choices the person makes in 설정 › AI 엔진 that the gateway itself applies (engine-prefs.json in
 * the data folder). Today one: "내 MCP 서버와 훅 불러오기" per engine — whether Workbench's conversations
 * start the person's own MCP servers and hooks. Off unless switched on (the owner, 2026-11-16: the public
 * build loads none of them by default; loading Achmage MCP is set separately per engine).
 */
export class EnginePrefs {
  private readonly file: string;
  private value: { personalTools: Partial<Record<Provider, boolean>>; gemini?: GeminiSettings; modelDefaults?: Partial<Record<Provider, ModelDefault>> };
  constructor(dataDir: string) {
    this.file = join(dataDir, "engine-prefs.json");
    this.value = { personalTools: {} };
    try {
      const read = JSON.parse(readFileSync(this.file, "utf8")) as { personalTools?: Record<string, unknown>; gemini?: Record<string, unknown>; modelDefaults?: Record<string, ModelDefault> };
      for (const provider of ["claude", "codex"] as const) if (read.personalTools?.[provider] === true) this.value.personalTools[provider] = true;
      for (const provider of ["claude", "codex", "gemini"] as const) {
        const value = read.modelDefaults?.[provider];
        if (value && typeof value.model === "string" && value.model && (value.effort === null || typeof value.effort === "string")) {
          (this.value.modelDefaults ??= {})[provider] = { model: value.model, effort: value.effort };
        }
      }
      if (read.gemini && typeof read.gemini === "object") this.value.gemini = parseGemini(read.gemini);
    } catch { /* Not set yet: every switch off. */ }
  }
  /** 설정 › AI 엔진 › Gemini: the opt-in (subscription login only, through agy's own sign-in; off until the person agrees). */
  gemini(): GeminiSettings { return this.value.gemini ?? { ...GEMINI_DEFAULT }; }
  setGemini(patch: Record<string, unknown>) {
    this.value = { ...this.value, gemini: parseGemini({ ...this.gemini(), ...patch }) };
    writeAtomic(this.file, JSON.stringify(this.value, null, 2));
    return this.gemini();
  }
  modelDefault(provider: Provider): ModelDefault | null { return this.value.modelDefaults?.[provider] ?? null; }
  setModelDefault(provider: Provider, choice: ModelDefault | null) {
    const modelDefaults = { ...this.value.modelDefaults };
    if (choice) modelDefaults[provider] = choice;
    else delete modelDefaults[provider];
    const next = { ...this.value, modelDefaults };
    writeAtomic(this.file, JSON.stringify(next, null, 2));
    this.value = next;
  }
  personalTools(provider: Provider) { return this.value.personalTools[provider] === true; }
  setPersonalTools(provider: Provider, on: boolean) {
    this.value = { ...this.value, personalTools: { ...this.value.personalTools, [provider]: on } };
    writeAtomic(this.file, JSON.stringify(this.value, null, 2));
  }
}

/**
 * `googleOptIn`: the one-time acknowledgement (off until the person agrees). `unattended` (0.5.7): "예약 · 자동 실행 ·
 * 다른 대화가 넘기는 일에도 쓰기" — on unless the person switched it off (provider-policy.ts).
 */
export type GeminiSettings = { googleOptIn: boolean; unattended: boolean };
const GEMINI_DEFAULT: GeminiSettings = { googleOptIn: false, unattended: true };
/** The opt-in and the switch are kept: an API-key or Enterprise choice stored before the owner's 2026-11-21 decision is dropped. */
function parseGemini(value: Record<string, unknown>): GeminiSettings {
  return { googleOptIn: value.googleOptIn === true, unattended: value.unattended !== false };
}
