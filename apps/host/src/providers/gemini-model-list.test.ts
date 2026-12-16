import { describe, expect, it } from "vitest";
import { agyModelList, groupEfforts, splitEffort } from "./gemini-model-list.ts";

// What `agy models` printed on a signed-in agy 1.5.31 (2026-12-16): a progress line, then `id<TAB>name` rows whose
// ids carry the thinking level. 0.6.3 read none of these rows and the model list stayed empty.
const REAL = [
  "Fetching available models...",
  "gemini-4-neon-high\tGemini 4 Neon (High)",
  "gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)",
  "gemini-4-neon-medium\tGemini 4 Neon (Medium)",
  "gemini-4-neon-low\tGemini 4 Neon (Low)",
  "gemini-4-carbon-medium\tGemini 4 Carbon (Medium)",
  "gemini-4-carbon-high\tGemini 4 Carbon (High)",
  "gemini-4-carbon-low\tGemini 4 Carbon (Low)",
  "gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)",
  "gemini-4-hydrogen-xhigh\tGemini 4 Hydrogen (XHigh)",
  "gemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)",
  "gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)",
  "gemini-pro-orchestrator-neon\tOrchestrator (Neon)",
  "gemini-pro-orchestrator\tOrchestrator (Carbon)",
  "gemini-pro-orchestrator-argon\tOrchestrator (Argon)",
  "claude-opus-5-5-low\tClaude Opus 5.5 (Low)",
  "claude-opus-5-5-medium\tClaude Opus 5.5 (Medium)",
  "claude-opus-5-5-high\tClaude Opus 5.5 (High)",
  "claude-sonnet-5-5-low\tClaude Sonnet 5.5 (Low)",
  "claude-sonnet-5-5-medium\tClaude Sonnet 5.5 (Medium)",
  "claude-sonnet-5-5-high\tClaude Sonnet 5.5 (High)",
  "",
].join("\n");

describe("agy's model list", () => {
  it("reads the real output: eight models, each with the thinking levels its ids carry", () => {
    const models = agyModelList(REAL);
    expect(models.map((model) => [model.id, model.label, model.efforts])).toEqual([
      ["gemini-4-neon", "Gemini 4 Neon", ["low", "medium", "high", "xhigh"]],
      ["gemini-4-carbon", "Gemini 4 Carbon", ["low", "medium", "high"]],
      ["gemini-4-hydrogen", "Gemini 4 Hydrogen", ["low", "medium", "high", "xhigh"]],
      // A bracket that is not a thinking level is part of the name, and such a row is a model of its own.
      ["gemini-pro-orchestrator-neon", "Orchestrator (Neon)", []],
      ["gemini-pro-orchestrator", "Orchestrator (Carbon)", []],
      ["gemini-pro-orchestrator-argon", "Orchestrator (Argon)", []],
      ["claude-opus-5-5", "Claude Opus 5.5", ["low", "medium", "high"]],
      ["claude-sonnet-5-5", "Claude Sonnet 5.5", ["low", "medium", "high"]],
    ]);
    expect(models.every((model) => model.defaultEffort === null && model.description === null)).toBe(true);
  });

  it("still reads the shapes older CLIs printed, and colour codes around them", () => {
    expect(agyModelList("  Gemini Pro (gemini-pro)\n  Gemini Flash (gemini-flash) (default)\n").map((model) => [model.id, model.label, model.isDefault])).toEqual([["gemini-pro", "Gemini Pro", false], ["gemini-flash", "Gemini Flash", true]]);
    expect(agyModelList("standin-pro\nstandin-flash\n").map((model) => model.id)).toEqual(["standin-pro", "standin-flash"]);
    expect(agyModelList("Models:\n- alpha-1   The first\n- beta-2 - the second\n").map((model) => model.id)).toEqual(["alpha-1", "beta-2"]);
    expect(agyModelList("\u001b[1mgemini-4-neon-high\u001b[0m\tGemini 4 Neon (High)\n").map((model) => [model.id, model.efforts])).toEqual([["gemini-4-neon", ["high"]]]);
    expect(agyModelList("Fetching available models...\n\n")).toEqual([]);
    expect(agyModelList("Please sign in to continue.\n")).toEqual([]);
  });

  it("groups by the level the name says, or by ids that share a base; never a lone id that merely ends like a level", () => {
    const rows = (list: [string, string][]) => list.map(([id, label]) => ({ id, label, isDefault: false }));
    // Bare ids (no names): two ids of one base are that base's levels; a lone "-high" id stays what it is.
    expect(groupEfforts(rows([["m-low", "m-low"], ["m-high", "m-high"], ["solo-high", "solo-high"]])).map((model) => [model.id, model.efforts])).toEqual([["m", ["low", "high"]], ["solo-high", []]]);
    // A name that says the level groups even a single row.
    expect(groupEfforts(rows([["one-max", "One (Max)"]])).map((model) => [model.id, model.label, model.efforts])).toEqual([["one", "One", ["max"]]]);
    // "(Extra)" is how agy names xhigh in a conversation's own selector.
    expect(groupEfforts(rows([["n-xhigh", "N (Extra)"], ["n-low", "N (Low)"]])).map((model) => model.efforts)).toEqual([["low", "xhigh"]]);
    // A default row marks its model.
    expect(groupEfforts([{ id: "d-low", label: "D (Low)", isDefault: false }, { id: "d-high", label: "D (High)", isDefault: true }])[0]!.isDefault).toBe(true);
  });

  it("reads an id typed with its level (0.6.3's 「모델 ID 직접 입력」) as the model and the level", () => {
    const models = agyModelList(REAL);
    expect(splitEffort("gemini-4-neon-xhigh", models)).toEqual({ model: "gemini-4-neon", effort: "xhigh" });
    expect(splitEffort("gemini-4-neon", models)).toEqual({ model: "gemini-4-neon", effort: null });
    // Carbon has no xhigh: the id is left as typed (the adapter then says what agy offers).
    expect(splitEffort("gemini-4-carbon-xhigh", models)).toEqual({ model: "gemini-4-carbon-xhigh", effort: null });
    // An id that ends like a level but is a model of its own.
    expect(splitEffort("gemini-pro-orchestrator-neon", models)).toEqual({ model: "gemini-pro-orchestrator-neon", effort: null });
    expect(splitEffort("something-else", models)).toEqual({ model: "something-else", effort: null });
  });
});
