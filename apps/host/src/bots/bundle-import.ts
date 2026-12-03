import { createHash } from "node:crypto";
import {
  BUNDLE_DATA, BUNDLE_EXPERT_ROLE, BUNDLE_FORMAT, BUNDLE_LIMITS, BUNDLE_MAIN, BUNDLE_MANIFEST, BUNDLE_VERSION, EXPERT_STARTERS, PLAN_LADDER, PLAN_USES, RESULT_FORMS, STEP_NATURES,
  TALK_FREQUENCIES, TABLE_STANCES, COMMAND_TEXT_LINE, type BundleData, type BundleExpert, type BundleManifest, type BundleTeam, type ProposalDraft,
} from "@workbench/contracts";
import { bundleParts } from "./bundle-export.ts";
import { BundleRefused, NAME_REFUSED, readZip } from "./bundle-zip.ts";
import { readDraft } from "./draft.ts";
import { breakFrames, HIDDEN } from "./text-guard.ts";

// 건네기, the receiving side (0.5.8 unit 55b, E2). A bundle is DATA from someone else. Nothing in it is run, enabled,
// installed or approved here: this module reads bytes and answers either a refusal with one plain line or the data with
// the proposal draft it becomes. The order of checks (each refuses before the next reads more):
//   1. the zip, by bundle-zip.ts's strict rules (size, entries, names, links, duplicates, overlaps, bombs, CRC);
//   2. manifest.json: JSON of bounded depth, exactly the known keys, this format, version 1 ONLY (another version is
//      refused, never guessed), the kind;
//   3. the archive holds exactly the parts the manifest lists (none more, none missing) and the parts the kind needs, and
//      every part's size and sha256 match the manifest (a manifest that lies is refused);
//   4. data.json: bounded depth, exactly the keys the format knows at every level (a field the format does not know —
//      a `grant`, an id, anything — is refused, naming it), the types and enums, no hidden or control characters;
//   5. the Markdown parts are exactly what the data renders to (what a person reads outside Workbench is what comes in);
//   6. a team's plan goes through the SAME intake as an engine's draft (draft.ts `readDraft`: bounds, one line per text,
//      the scrubber, frame markers broken) and carries NOTHING into a grant (review H1): the draft's grant is this
//      machine's narrowest default for the plan, exactly as for a plan typed here; a rule step's command must be a
//      plain literal line and becomes words in the step's instruction (when a member runs it, it is an ordinary
//      out-of-scope hold the receiver decides while reading the exact line). Any hidden character refuses (M1).

const refuse = (line: string): never => { throw new BundleRefused(line); };
const sha = (data: Buffer) => createHash("sha256").update(data).digest("hex");
type Raw = Record<string, unknown>;
const isObject = (value: unknown): value is Raw => Boolean(value) && typeof value === "object" && !Array.isArray(value);

function json(data: Buffer, name: string): unknown {
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(data); } catch { return refuse(`${name}이(가) UTF-8 글이 아닙니다.`); }
  let value: unknown;
  try { value = JSON.parse(text); } catch { return refuse(`${name}을(를) 읽지 못했습니다(JSON이 아닙니다).`); }
  const depth = (node: unknown, level: number): void => {
    if (level > BUNDLE_LIMITS.jsonDepth) refuse(`${name}이(가) 너무 깊게 겹쳐 있습니다.`);
    if (Array.isArray(node)) node.forEach((entry) => depth(entry, level + 1));
    else if (isObject(node)) Object.values(node).forEach((entry) => depth(entry, level + 1));
  };
  depth(value, 0);
  return value;
}

/** Exactly these keys (required ones must be there); an unknown key is refused by name. */
function keys(value: unknown, where: string, required: readonly string[], optional: readonly string[] = []): Raw {
  if (!isObject(value)) return refuse(`${where}의 모양이 이 형식과 다릅니다.`);
  for (const key of Object.keys(value)) if (!required.includes(key) && !optional.includes(key)) refuse(`이 형식이 모르는 칸이 있습니다: ${where}.${key}`);
  for (const key of required) if (!(key in value)) refuse(`빠진 칸이 있습니다: ${where}.${key}`);
  return value;
}

/** A text of the bundle: a string, bounded, no control or invisible characters (new lines only where `multiline`). */
function str(value: unknown, where: string, limit: number, multiline = false): string {
  if (typeof value !== "string") return refuse(`${where}이(가) 글자가 아닙니다.`);
  if (value.length > limit) refuse(`${where}이(가) 너무 깁니다(${limit}자까지).`);
  const probe = multiline ? value.replace(/[\n\t]/g, " ") : value;
  if (NAME_REFUSED.test(probe) || new RegExp(HIDDEN.source, "u").test(probe)) refuse(`${where}에 보이지 않는 글자나 제어 글자가 들어 있습니다.`);
  return value;
}
const optStr = (value: unknown, where: string, limit: number) => (value === undefined ? undefined : str(value, where, limit));
const strs = (value: unknown, where: string, count: number, limit: number) => {
  if (!Array.isArray(value)) return refuse(`${where}이(가) 목록이 아닙니다.`);
  if (value.length > count) refuse(`${where}이(가) 너무 많습니다(${count}개까지).`);
  return value.map((entry, index) => str(entry, `${where}[${index}]`, limit));
};
const oneOf = <T extends string>(value: unknown, where: string, allowed: readonly T[]): T => (allowed.includes(value as T) ? value as T : refuse(`${where}의 값을 이 형식이 모릅니다.`));

function readManifest(value: unknown): BundleManifest {
  const raw = keys(value, "manifest", ["format", "version", "kind", "title", "parts"]);
  if (raw.format !== BUNDLE_FORMAT) refuse("Achmage Workbench의 건네기 묶음이 아닙니다.");
  if (raw.version !== BUNDLE_VERSION) refuse(`이 묶음은 형식 ${typeof raw.version === "number" ? `${raw.version}판` : "판을 알 수 없음"}입니다. 이 Workbench는 형식 ${BUNDLE_VERSION}판만 읽습니다.`);
  const kind = oneOf(raw.kind, "manifest.kind", ["team", "expert"] as const);
  const title = str(raw.title, "manifest.title", 200);
  if (!Array.isArray(raw.parts) || raw.parts.length > BUNDLE_LIMITS.entries - 1) refuse("manifest.parts의 모양이 이 형식과 다릅니다.");
  const parts = (raw.parts as unknown[]).map((entry, index) => {
    const part = keys(entry, `manifest.parts[${index}]`, ["path", "kind", "bytes", "sha256"]);
    const bytes = part.bytes;
    if (!Number.isSafeInteger(bytes) || (bytes as number) < 0) refuse(`manifest.parts[${index}].bytes가 숫자가 아닙니다.`);
    if (typeof part.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(part.sha256)) refuse(`manifest.parts[${index}].sha256의 모양이 다릅니다.`);
    return { path: str(part.path, `manifest.parts[${index}].path`, BUNDLE_LIMITS.name).normalize("NFC"), kind: oneOf(part.kind, `manifest.parts[${index}].kind`, ["main", "role_note", "data"] as const), bytes: bytes as number, sha256: part.sha256 as string };
  });
  return { format: BUNDLE_FORMAT, version: BUNDLE_VERSION, kind, title, parts };
}

const TEAM_KEYS = ["title", "why", "goal", "doneCriteria", "roles", "steps"] as const;
const TEAM_OPTIONAL = ["goalAsResult", "use", "criteriaOpen", "removed", "way"] as const;
const ROLE_KEYS = ["name", "provider", "duty", "reads", "leaves", "when", "humanDecides", "linksTo", "skills"] as const;
const STEP_KEYS = ["seq", "role", "kind", "instruction", "handsOver"] as const;
const PROVIDERS = ["claude", "codex", "gemini"] as const;

function readTeam(value: unknown): BundleTeam {
  const raw = keys(value, "team", TEAM_KEYS, TEAM_OPTIONAL);
  if (!Array.isArray(raw.roles) || raw.roles.length > 8) refuse("team.roles의 모양이 이 형식과 다릅니다(8개까지).");
  if (!Array.isArray(raw.steps) || raw.steps.length > 20) refuse("team.steps의 모양이 이 형식과 다릅니다(20개까지).");
  const roles = (raw.roles as unknown[]).map((entry, index) => {
    const at = `team.roles[${index}]`;
    const role = keys(entry, at, ROLE_KEYS, ["skillWhy"]);
    return {
      name: str(role.name, `${at}.name`, 160), provider: oneOf(role.provider, `${at}.provider`, PROVIDERS),
      duty: str(role.duty, `${at}.duty`, 1600), reads: str(role.reads, `${at}.reads`, 1600), leaves: str(role.leaves, `${at}.leaves`, 1600), when: str(role.when, `${at}.when`, 1600),
      humanDecides: str(role.humanDecides, `${at}.humanDecides`, 1600), linksTo: str(role.linksTo, `${at}.linksTo`, 1600), skills: strs(role.skills, `${at}.skills`, 8, 64),
      ...(role.skillWhy !== undefined ? { skillWhy: str(role.skillWhy, `${at}.skillWhy`, 1600) } : {}),
    };
  });
  const steps = (raw.steps as unknown[]).map((entry, index) => {
    const at = `team.steps[${index}]`;
    const step = keys(entry, at, STEP_KEYS, ["nature", "why", "tool", "resultForm", "stance"]);
    if (!Number.isSafeInteger(step.seq)) refuse(`${at}.seq가 숫자가 아닙니다.`);
    let tool: BundleTeam["steps"][number]["tool"];
    if (step.tool !== undefined) {
      const kind = isObject(step.tool) ? step.tool.kind : undefined;
      if (kind === "converter") tool = { kind: "converter", name: str(keys(step.tool, `${at}.tool`, ["kind", "name"]).name, `${at}.tool.name`, 64) };
      else if (kind === "command") tool = { kind: "command", line: str(keys(step.tool, `${at}.tool`, ["kind", "line"]).line, `${at}.tool.line`, 800) };
      else if (kind === "none") { keys(step.tool, `${at}.tool`, ["kind"]); tool = { kind: "none" }; }
      else refuse(`${at}.tool의 값을 이 형식이 모릅니다.`);
    }
    return {
      seq: step.seq as number, role: str(step.role, `${at}.role`, 160), kind: oneOf(step.kind, `${at}.kind`, ["work", "review", "verify"] as const),
      instruction: str(step.instruction, `${at}.instruction`, 2400), handsOver: strs(step.handsOver, `${at}.handsOver`, 5, 800),
      ...(step.nature !== undefined ? { nature: oneOf(step.nature, `${at}.nature`, STEP_NATURES) } : {}),
      ...(step.why !== undefined ? { why: str(step.why, `${at}.why`, 1600) } : {}),
      ...(tool ? { tool } : {}),
      ...(step.resultForm !== undefined ? { resultForm: oneOf(step.resultForm, `${at}.resultForm`, RESULT_FORMS) } : {}),
      ...(step.stance !== undefined ? { stance: oneOf(step.stance, `${at}.stance`, TABLE_STANCES) } : {}),
    };
  });
  const criteriaOpen = raw.criteriaOpen === undefined ? undefined : (() => {
    if (!Array.isArray(raw.criteriaOpen) || raw.criteriaOpen.length > 10) return refuse("team.criteriaOpen의 모양이 이 형식과 다릅니다.");
    return (raw.criteriaOpen as unknown[]).map((entry, index) => {
      const open = keys(entry, `team.criteriaOpen[${index}]`, ["n", "open"]);
      if (!Number.isSafeInteger(open.n)) refuse(`team.criteriaOpen[${index}].n이 숫자가 아닙니다.`);
      return { n: open.n as number, open: str(open.open, `team.criteriaOpen[${index}].open`, 400) };
    });
  })();
  const removed = raw.removed === undefined ? undefined : (() => {
    if (!Array.isArray(raw.removed) || raw.removed.length > 20) return refuse("team.removed의 모양이 이 형식과 다릅니다.");
    return (raw.removed as unknown[]).map((entry, index) => {
      const at = `team.removed[${index}]`;
      const item = keys(entry, at, ["what", "how", "why"], ["into"]);
      return { what: str(item.what, `${at}.what`, 800), how: oneOf(item.how, `${at}.how`, ["removed", "merged"] as const), why: str(item.why, `${at}.why`, 800), ...(item.into !== undefined ? { into: str(item.into, `${at}.into`, 800) } : {}) };
    });
  })();
  const way = raw.way === undefined ? undefined : (() => {
    const item = keys(raw.way, "team.way", ["rung", "why"], ["notCheaper", "instead"]);
    return { rung: oneOf(item.rung, "team.way.rung", PLAN_LADDER), why: str(item.why, "team.way.why", 1600), ...(item.notCheaper !== undefined ? { notCheaper: str(item.notCheaper, "team.way.notCheaper", 1600) } : {}), ...(item.instead !== undefined ? { instead: str(item.instead, "team.way.instead", 1600) } : {}) };
  })();
  return {
    title: str(raw.title, "team.title", 480), why: str(raw.why, "team.why", 2400), goal: str(raw.goal, "team.goal", 2400),
    ...(raw.goalAsResult !== undefined ? { goalAsResult: optStr(raw.goalAsResult, "team.goalAsResult", 2400)! } : {}),
    ...(raw.use !== undefined ? { use: oneOf(raw.use, "team.use", PLAN_USES) } : {}),
    doneCriteria: strs(raw.doneCriteria, "team.doneCriteria", 10, 1200),
    ...(criteriaOpen ? { criteriaOpen } : {}), roles, steps, ...(removed ? { removed } : {}), ...(way ? { way } : {}),
  };
}

/** The longest role note of an expert (experts.ts ROLE_CHARS). */
export const EXPERT_ROLE_CHARS = 20_000;

function readExpert(value: unknown): BundleExpert {
  const raw = keys(value, "expert", ["name", "keeps", "role", "provider", "skills", "starter", "talkFrequency"]);
  const skills = strs(raw.skills, "expert.skills", 8, 64);
  for (const skill of skills) if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(skill)) refuse("expert.skills에 스킬 이름이 아닌 것이 있습니다.");
  const role = str(raw.role, "expert.role", EXPERT_ROLE_CHARS, true);
  if (!role.trim()) refuse("역할 노트가 비어 있습니다.");
  return {
    name: str(raw.name, "expert.name", 40), keeps: str(raw.keeps, "expert.keeps", 600), role,
    provider: raw.provider === null ? null : oneOf(raw.provider, "expert.provider", PROVIDERS), skills,
    starter: raw.starter === null ? null : oneOf(raw.starter, "expert.starter", EXPERT_STARTERS),
    talkFrequency: raw.talkFrequency === null ? null : oneOf(raw.talkFrequency, "expert.talkFrequency", TALK_FREQUENCIES),
  };
}

export type ParsedBundle = { manifest: BundleManifest; data: BundleData; main: string; sha256: string; bytes: number };

/** Steps 1–5 above: the bundle's data, or a BundleRefused. */
export function parseBundle(file: Buffer): ParsedBundle {
  const entries = readZip(file);
  const byName = new Map(entries.map((entry) => [entry.name, entry.data]));
  const manifestBytes = byName.get(BUNDLE_MANIFEST) ?? refuse("목록(manifest.json)이 없습니다.");
  const manifest = readManifest(json(manifestBytes, BUNDLE_MANIFEST));
  const listed = new Set(manifest.parts.map((part) => part.path));
  if (listed.size !== manifest.parts.length) refuse("목록에 같은 부분이 두 번 있습니다.");
  for (const name of byName.keys()) if (name !== BUNDLE_MANIFEST && !listed.has(name)) refuse(`목록에 없는 부분이 들어 있습니다: ${name}`);
  for (const part of manifest.parts) {
    const data = byName.get(part.path) ?? refuse(`목록에 있는 부분이 없습니다: ${part.path}`);
    if (data.length !== part.bytes || sha(data) !== part.sha256) refuse(`목록에 적힌 것과 내용이 다른 부분이 있습니다: ${part.path}`);
  }
  // M1 (review): a text a person reads must be the whole text — any character the shared normaliser calls hidden
  // (format characters, TAG characters, variation selectors, Hangul fillers, the braille blank …) refuses the bundle.
  for (const [name, data] of byName) {
    const hidden = data.toString("utf8").match(new RegExp(HIDDEN.source, "gu"))?.length ?? 0;
    if (hidden) refuse(`보이지 않는 글자가 ${hidden}개 들어 있습니다: ${name}`);
  }
  const dataPart = manifest.parts.find((part) => part.path === BUNDLE_DATA && part.kind === "data") ?? refuse("자료(data.json)가 없습니다.");
  const raw = keys(json(byName.get(dataPart.path)!, BUNDLE_DATA), "data", ["kind", manifest.kind]);
  if (raw.kind !== manifest.kind) refuse("목록과 자료의 종류가 다릅니다.");
  const data: BundleData = manifest.kind === "team" ? { kind: "team", team: readTeam(raw.team) } : { kind: "expert", expert: readExpert(raw.expert) };
  const title = data.kind === "team" ? data.team.title : data.expert.name;
  if (manifest.title !== title) refuse("목록과 자료의 제목이 다릅니다.");
  // Exactly the parts this data renders to, with the same bytes (the Markdown a person reads is what comes in).
  const expected = bundleParts(data);
  if (expected.length !== manifest.parts.length) refuse("이 종류의 묶음에 있어야 할 부분과 다릅니다.");
  for (const part of expected) {
    const listedPart = manifest.parts.find((entry) => entry.path === part.path && entry.kind === part.kind) ?? refuse(`있어야 할 부분이 없습니다: ${part.path}`);
    if (!byName.get(listedPart.path)!.equals(Buffer.from(part.text, "utf8"))) refuse(`읽는 글과 들일 내용이 다릅니다: ${part.path}`);
  }
  if (data.kind === "expert" && !byName.has(BUNDLE_EXPERT_ROLE)) refuse("역할 노트가 없습니다.");
  if (!byName.has(BUNDLE_MAIN)) refuse("읽어 보기가 없습니다.");
  return { manifest, data, main: byName.get(BUNDLE_MAIN)!.toString("utf8"), sha256: sha(file), bytes: file.length };
}

/** The command lines of a team's rule steps — TEXT the receiver reads; never a grant entry (review H1). */
export const commandLines = (team: BundleTeam) => [...new Set(team.steps.flatMap((step) => (step.tool?.kind === "command" ? [step.tool.line] : [])))];

const SHELLS = new Set(["sh", "bash", "zsh", "fish", "dash", "ksh", "csh", "tcsh", "pwsh", "powershell", "cmd", "python", "python2", "python3", "py", "node", "nodejs", "deno", "bun", "perl", "ruby", "php", "lua", "osascript", "env", "xargs", "sudo", "doas", "eval", "exec", "source", ".", "nohup", "timeout", "nice", "busybox", "awk", "gawk", "sed", "find", "make", "npx", "npm", "pnpm", "yarn", "pip", "pipx", "uv", "cargo", "go", "java", "dotnet", "Rscript", "R", "julia", "ssh", "curl", "wget"]);

/**
 * A rule step's command must be a plain literal line a person can read as it is: no grant syntax (`re:`, `exact:`), no
 * shell syntax (`; & | $ \` < > ( ) { } * ? ! ~` quotes, backslash), no interpreter / shell / downloader / runner as its
 * program, no program given by a path. Otherwise the bundle is refused with the place named.
 */
export function literalCommand(line: string, where: string): string {
  const text = line.trim();
  if (!text) return refuse(`${where}: 명령이 비어 있습니다.`);
  if (/^(re|exact|prefix):/i.test(text)) refuse(`${where}: 명령 자리에 허락 범위의 형식(${text.split(":")[0]}:)이 들어 있습니다.`);
  if (/[;&|$`<>(){}*?!~'"\\\n\r]/.test(text)) refuse(`${where}: 명령에 셸 문법이 들어 있습니다 — 그대로 읽히는 한 줄만 받습니다.`);
  const program = text.split(/\s+/)[0]!;
  if (program.includes("/") || SHELLS.has(program) || SHELLS.has(program.toLowerCase())) refuse(`${where}: 「${program}」은(는) 아무 코드나 돌릴 수 있는 프로그램이라 규칙 단계의 명령으로 받지 않습니다.`);
  return text;
}

/**
 * Step 6: the proposal draft a team becomes — through draft.ts's intake. The draft carries NO grant from the bundle
 * (review H1): readDraft builds this machine's narrowest default from the plan's roles and steps, exactly as for a plan
 * typed here. A command rule step keeps its nature; its command becomes words in its instruction and its tool `none`.
 */
export function teamDraft(team: BundleTeam, scrub: (text: string) => string): ProposalDraft {
  const input = {
    kind: "new_project", targetWorkId: null, title: team.title, why: team.why, understanding: [], goal: team.goal, doneCriteria: team.doneCriteria, properties: {},
    roles: team.roles.map((role) => ({ name: role.name, provider: role.provider, duty: role.duty, reads: role.reads, skills: role.skills, leaves: role.leaves, when: role.when, humanDecides: role.humanDecides, linksTo: role.linksTo, ...(role.skillWhy ? { skillWhy: role.skillWhy } : {}) })),
    steps: team.steps.map((step, index) => {
      if (step.tool?.kind !== "command") return { ...step };
      const line = literalCommand(step.tool.line, `${step.seq}단계의 명령(team.steps[${index}].tool.line)`);
      return { ...step, tool: { kind: "none" }, instruction: `${step.instruction} — ${COMMAND_TEXT_LINE} ${line}` };
    }),
    openQuestions: [],
    ...(team.goalAsResult ? { goalAsResult: team.goalAsResult } : {}), ...(team.use ? { use: team.use } : {}),
    ...(team.removed ? { removed: team.removed } : {}), ...(team.way ? { way: team.way } : {}), ...(team.criteriaOpen ? { criteriaOpen: team.criteriaOpen } : {}),
  };
  const read = readDraft(input, { workId: null, scrub });
  if (!read.ok) return refuse(`계획을 받아들일 수 없습니다: ${read.errors.slice(0, 3).join(" · ")}`);
  return read.draft;
}

/** An expert's role note as it will be kept: frame markers broken (it is shown in full first, in this form). */
export const expertRoleText = (expert: BundleExpert) => breakFrames(expert.role).replace(/\s+$/, "");
