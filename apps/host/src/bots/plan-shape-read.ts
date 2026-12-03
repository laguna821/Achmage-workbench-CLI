import { PLAN_LADDER, PLAN_RUNG_LABEL, PLAN_USES, STEP_NATURES, type GrantDraft, type PlanRung, type PlanShape, type PlanUse, type ProposalStep, type RemovedEntry, type StepNature, type StepShape, type StepTool } from "@workbench/contracts";
import { commandCovered, parseCommandLine } from "./policy-command.ts";

// The plan's new fields as `workbench-bot propose` hands them in (0.5.8 51d, plan-shape.ts): each one optional, checked
// with a Korean line naming the field, every text bounded and made one line by the same helpers as the rest of the
// draft (draft.ts passes them in). Absent fields stay absent, so a 0.5.7 draft keeps its content and its hash.

export const SHAPE_LIMITS = {
  goalAsResult: 600, today: 20, todayStep: 200,
  removed: 20, removedWhat: 200, removedWhy: 300, removedInto: 200,
  wayWhy: 400, notCheaper: 400, instead: 300,
  stepWhy: 300, toolName: 64, toolLine: 200,
} as const;

type Raw = Record<string, unknown>;
type Helpers = {
  text: (value: unknown, path: string, limit: number, required?: boolean) => string | undefined;
  list: (value: unknown, path: string, limit: number, required?: boolean) => unknown[] | undefined;
  fail: (path: string, message: string) => void;
  isObject: (value: unknown) => value is Raw;
  unknownKeys: (value: Raw, allowed: Set<string>, path: string) => void;
};

const USE_WORDS = "once(한 번 쓰고 끝), repeated(되풀이), handed(남에게 넘김 · 바깥으로) 중 하나여야 합니다.";
const NATURE_WORDS = "rule(규칙으로 맞고 틀림이 갈리는 일), criteria(기준을 주면 되는 일), judgement(내 안목이 드는 일) 중 하나여야 합니다.";
const RUNG_WORDS = `${PLAN_LADDER.map((rung) => `${rung}(${PLAN_RUNG_LABEL[rung]})`).join(", ")} 중 하나여야 합니다.`;
const TOOL_WORDS = "{ \"kind\": \"converter\", \"name\" } | { \"kind\": \"command\", \"line\" } | { \"kind\": \"none\" } 중 하나여야 합니다.";
const REMOVED_KEYS = new Set(["what", "how", "why", "into"]);
const WAY_KEYS = new Set(["rung", "why", "notCheaper", "instead"]);
const UNKNOWN_WORDS = new Set(["unknown", "모름", "몰라요", "모릅니다"]);

/** The plan-level fields of 0.5.8 from a draft as handed in; only the ones present. */
export function readPlanShape(input: Raw, h: Helpers): PlanShape {
  const shape: PlanShape = {};
  if (input.goalAsResult !== undefined && input.goalAsResult !== null) {
    const goal = h.text(input.goalAsResult, "goalAsResult", SHAPE_LIMITS.goalAsResult, false);
    if (goal) shape.goalAsResult = goal;
  }
  if (input.use !== undefined && input.use !== null) {
    if (!PLAN_USES.includes(input.use as PlanUse)) h.fail("use", USE_WORDS);
    else shape.use = input.use as PlanUse;
  }
  if (input.today !== undefined && input.today !== null) {
    if (typeof input.today === "string" && UNKNOWN_WORDS.has(input.today.trim())) shape.today = "unknown";
    else if (!Array.isArray(input.today)) h.fail("today", "사람이 말한 지금의 단계 목록([…])이거나 \"unknown\"(모름)이어야 합니다.");
    else {
      const steps = (h.list(input.today, "today", SHAPE_LIMITS.today) ?? []).map((entry, index) => h.text(entry, `today[${index}]`, SHAPE_LIMITS.todayStep)).filter((entry): entry is string => entry !== undefined);
      if (steps.length === input.today.length) shape.today = steps;
    }
  }
  if (input.removed !== undefined && input.removed !== null) {
    const kept: RemovedEntry[] = [];
    (h.list(input.removed, "removed", SHAPE_LIMITS.removed) ?? []).forEach((entry, index) => {
      const path = `removed[${index}]`;
      if (!h.isObject(entry)) return h.fail(path, "{ \"what\", \"how\", \"why\", \"into\" } 모양이어야 합니다.");
      h.unknownKeys(entry, REMOVED_KEYS, path);
      const what = h.text(entry.what, `${path}.what`, SHAPE_LIMITS.removedWhat);
      const how = entry.how;
      if (how !== "removed" && how !== "merged") h.fail(`${path}.how`, "removed(없앰) 또는 merged(합침)여야 합니다.");
      const why = h.text(entry.why, `${path}.why`, SHAPE_LIMITS.removedWhy);
      const into = h.text(entry.into, `${path}.into`, SHAPE_LIMITS.removedInto, false);
      if (how === "merged" && !into) h.fail(`${path}.into`, "합친 것에는 into(무엇으로 합쳤는지)가 있어야 합니다.");
      if (what !== undefined && why !== undefined && (how === "removed" || (how === "merged" && into))) kept.push({ what, how, why, ...(how === "merged" && into ? { into } : {}) });
    });
    if (Array.isArray(input.removed)) shape.removed = kept;
  }
  if (input.way !== undefined && input.way !== null) {
    const way = input.way;
    if (!h.isObject(way)) h.fail("way", "{ \"rung\", \"why\", \"notCheaper\", \"instead\" } 모양이어야 합니다.");
    else {
      h.unknownKeys(way, WAY_KEYS, "way");
      const rung = way.rung;
      const valid = PLAN_LADDER.includes(rung as PlanRung);
      if (!valid) h.fail("way.rung", RUNG_WORDS);
      const why = h.text(way.why, "way.why", SHAPE_LIMITS.wayWhy);
      const notCheaper = h.text(way.notCheaper, "way.notCheaper", SHAPE_LIMITS.notCheaper, false);
      const instead = h.text(way.instead, "way.instead", SHAPE_LIMITS.instead, false);
      if (valid && rung !== "remove" && !notCheaper) {
        const cheaper = PLAN_LADDER.slice(0, PLAN_LADDER.indexOf(rung as PlanRung)).map((entry) => PLAN_RUNG_LABEL[entry]).join(" → ");
        h.fail("way.notCheaper", `더 싼 답(${cheaper})으로 안 되는 까닭을 한 줄로 적어 주세요.`);
      }
      if ((rung === "remove" || rung === "tool") && !instead) h.fail("way.instead", "팀 없이 어떻게 하는지 한 줄을 적어 주세요(프로젝트 노트에 「이 일은 팀 없이: …」로 남습니다).");
      if (valid && why !== undefined) shape.way = { rung: rung as PlanRung, why, ...(notCheaper ? { notCheaper } : {}), ...(instead ? { instead } : {}) };
    }
  }
  return shape;
}

/** A step's 0.5.8 fields (nature, why, the tool of a rule step); only the ones present. */
export function readStepShape(entry: Raw, path: string, h: Pick<Helpers, "text" | "fail" | "isObject">): StepShape {
  const shape: StepShape = {};
  if (entry.nature !== undefined && entry.nature !== null) {
    if (!STEP_NATURES.includes(entry.nature as StepNature)) h.fail(`${path}.nature`, NATURE_WORDS);
    else shape.nature = entry.nature as StepNature;
  }
  if (entry.why !== undefined && entry.why !== null) {
    const why = h.text(entry.why, `${path}.why`, SHAPE_LIMITS.stepWhy, false);
    if (why) shape.why = why;
  }
  if (entry.tool !== undefined && entry.tool !== null) {
    if (entry.nature !== "rule") h.fail(`${path}.tool`, "도구는 규칙으로 갈리는 단계(nature: rule)에만 적습니다.");
    else {
      const tool = toolOf(entry.tool, `${path}.tool`, h);
      if (tool) shape.tool = tool;
    }
  }
  return shape;
}

function toolOf(value: unknown, path: string, h: Pick<Helpers, "text" | "fail" | "isObject">): StepTool | null {
  if (!h.isObject(value)) { h.fail(path, TOOL_WORDS); return null; }
  switch (value.kind) {
    case "none": return { kind: "none" };
    case "converter": { const name = h.text(value.name, `${path}.name`, SHAPE_LIMITS.toolName); return name ? { kind: "converter", name } : null; }
    case "command": { const line = h.text(value.line, `${path}.line`, SHAPE_LIMITS.toolLine); return line ? { kind: "command", line } : null; }
    default: h.fail(path, TOOL_WORDS); return null;
  }
}

/**
 * A rule step's command must be one the grant lets run without asking (the same rule as the approval broker's,
 * `commandCovered`): a tool outside the grant would stop the team with a card the plan did not show.
 */
export function checkStepTools(steps: ProposalStep[], grant: GrantDraft, raw: unknown, fail: (path: string, message: string) => void) {
  const entries = Array.isArray(raw) ? raw : [];
  for (const step of steps) {
    if (step.tool?.kind !== "command") continue;
    const index = entries.findIndex((entry) => entry && typeof entry === "object" && (entry as Raw).seq === step.seq);
    if (!commandCovered(step.tool.line, parseCommandLine(step.tool.line), grant.commands.allow)) fail(`steps[${index}].tool.line`, "허락 범위(grant.commands.allow)에 없는 명령입니다. 범위에 넣거나 다른 도구를 적어 주세요.");
  }
}
