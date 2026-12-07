import type { MemberStartSettings, ProposalDraft, ProposalRevision, ProposalRole, Provider, TeamReviewOptions } from "@workbench/contracts";
import { HttpError } from "../errors.ts";
import { DRAFT_LIMITS } from "./draft.ts";
import { breakFrames } from "./text-guard.ts";

const invalid = (line: string): never => { throw new HttpError(400, "team_review", line); };
const object = (value: unknown): Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : invalid("검토할 팀 구성을 확인해 주세요.");
const providerOf = (value: unknown): Provider => value === "codex" || value === "claude" || value === "gemini" ? value : invalid("팀원의 엔진을 골라 주세요.");

export function reviewedDraft(base: ProposalRevision, raw: unknown, options: TeamReviewOptions, scrub: (text: string) => string, checkModels = true): ProposalDraft {
  const input = object(raw);
  const text = (value: unknown, max: number, field: string, required = false) => {
    if (typeof value !== "string" || value.length > max || (required && !value.trim())) return invalid(`${field} 칸을 확인해 주세요 (최대 ${max}자).`);
    return breakFrames(scrub(value.trim()));
  };
  if (typeof input.localAccess !== "boolean" || !Array.isArray(input.roles) || !input.roles.length || input.roles.length > DRAFT_LIMITS.roles) return invalid("팀원은 1~8명으로 구성해 주세요.");
  const keys = new Map<string, string>();
  const names = new Set<string>();
  const sources = new Set<string>();
  const roles = input.roles.map((row): ProposalRole => {
    const value = object(row);
    const key = text(value.key, 130, "팀원 식별자", true);
    const name = text(value.name, DRAFT_LIMITS.roleName, "역할 이름", true);
    if (keys.has(key) || names.has(name)) return invalid("같은 팀원이나 역할 이름이 두 번 들어 있습니다.");
    names.add(name); keys.set(key, name);
    const source = base.roles.find(role => role.name === value.source);
    if (value.source !== null && (!source || sources.has(source.name))) return invalid("기준 판에 있는 팀원을 확인해 주세요.");
    if (source) sources.add(source.name);
    const provider = providerOf(value.provider);
    const engine = options.engines.find(entry => entry.provider === provider);
    const inherited = source ? options.defaults[source.name] : undefined;
    const defaultModel = (inherited?.provider === provider ? inherited.model : null) ?? engine?.modelDefault?.model;
    const model = value.model === null ? defaultModel ?? null : text(value.model, 200, "모델", true);
    const defaultEffort = (inherited?.provider === provider && inherited.model === model ? inherited.effort : null) ?? (engine?.modelDefault?.model === model ? engine?.modelDefault?.effort : null);
    const effort = value.effort === null ? defaultEffort ?? null : text(value.effort, 40, "추론 강도", true);
    const listed = options.engines.find(engine => engine.provider === provider)?.models.find(entry => entry.id === model);
    if (checkModels && model && !listed) return invalid(`「${name}」의 모델을 이 엔진에서 다시 골라 주세요.`);
    if (effort && (!model || (checkModels && !listed?.efforts.includes(effort)))) return invalid(`「${name}」 모델의 추론 강도를 확인해 주세요.`);
    if ((value.access !== "inherit" && value.access !== "plan") || typeof value.browser !== "boolean") return invalid("팀원의 접근 방식과 프로젝트 웹 탭 설정을 확인해 주세요.");
    let writePaths: string[] | null = null;
    if (value.writePaths !== null) {
      if (value.access !== "plan" || !Array.isArray(value.writePaths) || value.writePaths.length > DRAFT_LIMITS.grantPaths) return invalid("팀원 쓰기 경로는 작전지도 범위에서 정할 수 있습니다.");
      writePaths = [...new Set(value.writePaths.map(path => {
        const clean = text(path, DRAFT_LIMITS.grantPath, "프로젝트 안 쓰기 경로", true).replaceAll("\\", "/");
        if (/[:\x00-\x1f]/.test(clean) || clean.split("/").some(part => !part || part === "." || part === "..")) return invalid("쓰기 경로는 프로젝트 안의 파일 또는 폴더 이름으로 적어 주세요.");
        return clean;
      }))];
    }
    if (value.projectReadsOnly !== undefined && typeof value.projectReadsOnly !== "boolean") return invalid("자료 읽기 범위를 확인해 주세요.");
    const excludedMcp = value.excludedMcp ?? [];
    if (!Array.isArray(excludedMcp) || excludedMcp.some(id => typeof id !== "string" || !id.startsWith("mcp:") || !base.grant.tools.includes(id))) return invalid("작전지도에 등록된 MCP 도구를 확인해 주세요.");
    if (value.access !== "plan" && (value.projectReadsOnly || excludedMcp.length)) return invalid("개별 예외는 작전지도 범위에서 정해 주세요.");
    const settings: MemberStartSettings = { model, effort, instructions: text(value.instructions, 1200, "개별 지시"), access: value.access, browser: value.browser, writePaths,
      ...(value.projectReadsOnly ? { projectReadsOnly: true } : {}), ...(excludedMcp.length ? { excludedMcp: [...new Set(excludedMcp)].sort() } : {}) };
    const original = source ?? { reads: "", skills: [], when: "", humanDecides: "", linksTo: "" };
    return { ...original, name, provider, duty: text(value.duty, DRAFT_LIMITS.roleText, "맡은 목표", true), leaves: text(value.leaves, DRAFT_LIMITS.roleText, "남길 결과", true), startSettings: settings };
  });
  if (!Array.isArray(input.assignments) || input.assignments.length !== base.steps.length) return invalid("각 단계의 담당 팀원을 정해 주세요.");
  const assignments = input.assignments;
  const steps = base.steps.map((step, index) => {
    const role = keys.get(assignments[index]);
    if (!role) return invalid(`${step.seq}단계를 맡을 팀원을 골라 주세요.`);
    return { ...step, role };
  });
  const { hash, by: _by, at: _at, readiness: _readiness, ...draft } = base;
  return { ...draft, roles, steps, grant: { ...base.grant, engines: [...new Set([...base.grant.engines, ...roles.map(role => role.provider)])] },
    startReview: { baseHash: hash, instructions: text(input.instructions, 2000, "팀 공통 지시"), localAccess: input.localAccess } };
}
