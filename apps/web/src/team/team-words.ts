import type { ApprovalGrant, EvidenceRef, GrantDraft, OutsideEffect, PermissionRequest, ProvisionStepName, RunWaitingItem, WorkflowRun, WorkflowStep } from "@workbench/contracts";

// The plain sentences the team screens say (plan § 2.2 words; humanities professors read them): never an id, a
// code or JSON. Each says only what the record shows: "전달됨" is not "끝남", a request held is "실행하지 않았습니다".

const EFFECT_WORD: Record<OutsideEffect, string> = {
  send_message: "메시지 보내기", send_email: "메일 보내기", publish: "게시", delete_outside: "프로젝트 밖 삭제", purchase: "구매",
};

const day = (at: number) => new Date(at).toLocaleDateString("ko-KR", { month: "long", day: "numeric" });
export const clock = (at: number) => new Date(at).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false });
export const when = (at: number, now = Date.now()) => (new Date(at).toDateString() === new Date(now).toDateString() ? clock(at) : `${day(at)} ${clock(at)}`);

/** A command entry as a person reads it: `exact:[folder] line` (범위에 추가) → the line (and its folder when not the project's). */
export const commandWord = (entry: string) => {
  const exact = /^exact:\[([^\]]*)\] (.+)$/.exec(entry);
  if (exact) return exact[1] && exact[1] !== "." ? `${exact[2]} (폴더 ${exact[1]})` : exact[2]!;
  return entry.replace(/^re:/, "");
};
/** A place entry: `exact:<file>`, `tree:<folder>` (범위에 추가) → the path, a folder said so. */
export const placeWord = (entry: string) => (entry.startsWith("tree:") ? `${entry.slice(5)} 폴더` : entry.replace(/^exact:/, ""));

const TOOL_WORD = (tool: string) => {
  if (tool === "workbench-peers") return "이 프로젝트의 다른 대화 읽기";
  if (tool === "workbench-team") return "팀의 단계 알리기";
  if (tool.startsWith("credential:")) return `보관함 항목 「${tool.slice(11)}」`;
  if (tool.startsWith("browser:")) return `브라우저로 ${tool.slice(8)} 열기`;
  if (tool.startsWith("mcp:")) return `연결 도구 ${tool.slice(4)}`;
  return tool;
};

/** 허락 범위 in plain sentences, in the order a person asks: where it writes, reads, runs, goes on the web, what it never does unasked, for how long. */
export function grantLines(grant: GrantDraft): string[] {
  const lines: string[] = [];
  lines.push(grant.files.write === "project" ? "이 프로젝트 폴더 안에서만 고칩니다." : grant.files.write.length ? `고칠 수 있는 곳: ${grant.files.write.map(placeWord).join(", ")}` : "파일은 고치지 않습니다.");
  lines.push(grant.files.read === "project" ? "읽기도 이 프로젝트 폴더 안에서 합니다." : "읽기는 어디서나 합니다(막아 둔 곳은 빼고).");
  if (grant.files.readPaths?.length) lines.push(`더 읽을 수 있는 파일: ${grant.files.readPaths.map(placeWord).join(", ")}`);
  lines.push(grant.commands.allow.length ? `묻지 않고 쓰는 명령: ${grant.commands.allow.map(commandWord).join(", ")}` : "정한 명령이 없어, 명령은 실행하기 전에 멈추고 기다립니다.");
  lines.push(grant.network.fetch === "none" ? "웹은 쓰지 않습니다." : grant.network.fetch === "read" ? "웹은 읽기만 합니다." : `읽을 수 있는 사이트: ${grant.network.fetch.join(", ")}`);
  // Every class the messenger's line names (offer-text.ts grantLine): read tools, stored credentials, tools that act outside.
  const classes = grantToolClasses(grant);
  if (classes.read.length) lines.push(`읽기 도구: ${classes.read.map(TOOL_WORD).join(", ")}`);
  if (classes.team.length) lines.push(`쓰는 도구: ${classes.team.map(TOOL_WORD).join(", ")}`);
  if (classes.credentials.length) lines.push(`비밀 보관함 항목 ${classes.credentials.length}개: ${classes.credentials.join(", ")}`);
  if (classes.outside.length) lines.push(`바깥에 쓸 수 있는 도구 ${classes.outside.length}개: ${classes.outside.map(TOOL_WORD).join(", ")}`);
  const asks = (Object.keys(EFFECT_WORD) as OutsideEffect[]).filter((effect) => grant.effects[effect] === "ask").map((effect) => EFFECT_WORD[effect]);
  const denies = (Object.keys(EFFECT_WORD) as OutsideEffect[]).filter((effect) => grant.effects[effect] !== "ask").map((effect) => EFFECT_WORD[effect]);
  // 0.5.8 53b (C4): "ask" means the member drafts and the person sends — never run by a member.
  if (asks.length) lines.push(`${asks.join(", ")}: 팀원은 초안만 올리고, 보내는 것은 사람입니다.`);
  if (denies.length) lines.push(`${denies.join(", ")}는 하지 않습니다.`);
  const budget = grant.budget;
  lines.push(`${budget.expiresAt ? `${day(budget.expiresAt)}까지, ` : ""}하루 ${budget.maxRunsPerDay}번, 동시에 ${budget.maxConcurrent}개, 단계 ${budget.maxSteps}개까지.`);
  return lines;
}

/** The gateway's own read tools (offer-text.ts READ_TOOLS); the team's and the expert's own tools are its registration. */
const READ_TOOLS = new Set(["workbench-peers", "workbench-find"]);
const OWN_TOOLS = new Set(["workbench-team", "workbench-bot"]);
export function grantToolClasses(grant: GrantDraft): { read: string[]; team: string[]; credentials: string[]; outside: string[] } {
  const read: string[] = [], team: string[] = [], credentials: string[] = [], outside: string[] = [];
  for (const tool of grant.tools) {
    if (READ_TOOLS.has(tool)) read.push(tool);
    else if (OWN_TOOLS.has(tool)) team.push(tool);
    else if (tool.startsWith("credential:")) credentials.push(tool.slice(11));
    else outside.push(tool);
  }
  return { read, team, credentials, outside };
}

/**
 * The warning the messenger's message carries (offer-text.ts outsideLine), so the PC never says less than the phone:
 * a grant with stored credentials or tools that can write or send outside the project, used without asking.
 */
export function outsideWarning(grant: GrantDraft): string | null {
  const { credentials, outside } = grantToolClasses(grant);
  const count = credentials.length + outside.length;
  return count ? `주의: 이 허락 범위로는 프로젝트 밖에 쓰거나 보낼 수 있는 도구 · 항목 ${count}개를 묻지 않고 씁니다.` : null;
}

export const GRANT_STATE_WORD: Record<ApprovalGrant["state"], string> = { active: "켜짐", paused: "멈춤", expired: "기한 지남", revoked: "거둠", exhausted: "다 씀" };

export const PROVISION_STEP_WORD: Record<ProvisionStepName, string> = {
  work: "프로젝트 정하기", note: "프로젝트 노트에 작전지도 쓰기", team: "팀 만들기", sessions: "팀원 대화 만들기", grant: "허락 범위 켜기", run: "첫 단계 보내기",
  // 0.5.7 C4: making an expert from its plan.
  expert: "전문가와 역할 노트 만들기", missions: "상시 임무와 예약 만들기",
};

export const BASIS_WORD = { record: "기록에서 확인", interpretation: "해석", unknown: "아직 모름" } as const;
export const BASIS_ICON = { record: "check", interpretation: "bulb", unknown: "help" } as const;

/** Where a fact rests, as a short name a person can open (or read). */
export function evidenceLabel(ref: EvidenceRef, names: { session: (id: string) => string | null; document: (id: string) => string | null }): string {
  switch (ref.kind) {
    case "item": return `대화 「${names.session(ref.sessionId) ?? "지난 대화"}」`;
    case "document": return `문서 「${names.document(ref.artifactId) ?? "문서"}」${ref.revision ? ` ${ref.revision}판` : ""}`;
    case "file": return `파일 ${ref.path.split(/[\\/]/).pop() ?? ref.path}`;
    case "url": { try { return `웹 ${new URL(ref.url).host}`; } catch { return "웹 주소"; } }
    case "external": return `${ref.system} 기록`;
  }
}

/** A held request in a person's words: what it would have done, and to what. */
export function requestWords(request: PermissionRequest): { what: string; target: string } {
  const kind = { command: "명령 실행", edit: "파일 고치기", read: "파일 읽기", fetch: "웹에서 가져오기", mcp: "연결 도구 쓰기", other: "그 밖의 동작" }[request.kind];
  // The engine's own prompt ("이 명령을 실행할까요?") is a question to a person, not a name: the kind names it.
  return { what: request.title && !/[?？]$/.test(request.title.trim()) ? request.title : kind, target: request.targets.join(", ") || "대상을 알 수 없음" };
}

/** One step's line on the run card: what it waits for, what it handed in, or what it does. */
export function stepLine(step: WorkflowStep): string {
  if (step.waiting?.kind === "person") return step.waiting.question;
  if (step.waiting?.kind === "tool") return step.waiting.for;
  if (step.waiting?.kind === "external") return `${step.waiting.for}${step.waiting.until ? `, ${day(step.waiting.until)}까지 조용히 기다립니다` : ""}`;
  if (step.state === "needs_check" || step.state === "failed") return step.problem ?? (step.state === "failed" ? "이 단계가 실패했습니다." : "결과를 모릅니다. 다시 하지 않고 멈춰 두었습니다.");
  if (step.summary && (step.state === "verified" || step.state === "turn_done")) return step.summary;
  return step.instruction;
}

/** "일감 3단계 중 1단계 끝남": steps verified or skipped. */
export function runLine(run: WorkflowRun): string {
  const ended = run.steps.filter((step) => step.state === "verified" || step.state === "skipped").length;
  if (run.state === "done") return `일감 ${run.steps.length}단계 모두 끝남`;
  return `일감 ${run.steps.length}단계 중 ${ended}단계 끝남`;
}

/** The choices of a held request's card (the workflow unit's three words). */
export const HOLD_CHOICES = ["이번만 허용", "범위에 추가", "거절"] as const;
export const isHoldItem = (item: Pick<RunWaitingItem, "choices">) => Boolean(item.choices && HOLD_CHOICES.every((choice) => item.choices!.includes(choice)));

/** What a newer revision of a grant allows that the older did not, in the plan's words (범위에 추가). */
export function grantAdded(before: GrantDraft, after: GrantDraft): string[] {
  const fresh = (a: string[], b: string[]) => b.filter((entry) => !a.includes(entry));
  const lines: string[] = [];
  const commands = fresh(before.commands.allow, after.commands.allow);
  if (commands.length) lines.push(`묻지 않고 쓰는 명령: ${commands.map(commandWord).join(", ")}`);
  const writes = Array.isArray(after.files.write) ? fresh(Array.isArray(before.files.write) ? before.files.write : [], after.files.write) : [];
  if (writes.length) lines.push(`고칠 수 있는 곳: ${writes.map(placeWord).join(", ")}`);
  const reads = fresh(before.files.readPaths ?? [], after.files.readPaths ?? []);
  if (reads.length) lines.push(`더 읽을 수 있는 파일: ${reads.map(placeWord).join(", ")}`);
  const hosts = Array.isArray(after.network.fetch) ? fresh(Array.isArray(before.network.fetch) ? before.network.fetch : [], after.network.fetch) : [];
  if (hosts.length) lines.push(`읽을 수 있는 사이트: ${hosts.join(", ")}`);
  const tools = fresh(before.tools, after.tools);
  if (tools.length) lines.push(`쓰는 도구: ${tools.map(TOOL_WORD).join(", ")}`);
  return lines;
}
export const BUDGET_CHOICES = ["이어서 하기", "여기까지"] as const;
export const isBudgetItem = (item: Pick<RunWaitingItem, "choices">) => Boolean(item.choices && BUDGET_CHOICES.every((choice) => item.choices!.includes(choice)) && item.choices.length === 2);

// ── 0.5.7 F1: limits on a team step (the budget-style card) ─────────────────────────────────────

export type LimitCause = "budget" | "usage" | "repeat";
/** The card's heading by what held the step. */
export const LIMIT_HEADING: Record<LimitCause, string> = { budget: "허락 범위의 한도", usage: "사용 한도", repeat: "같은 요청 반복" };
/** The cause of a 지금 line: the gateway starts it with the heading and a colon. */
export const causeOfLine = (line: string): LimitCause => (line.startsWith("사용 한도") ? "usage" : line.startsWith("같은 요청 반복") ? "repeat" : "budget");
/** "12시 30분에 풀립니다" — when the engine's usage frees (usage only). */
export function untilWords(until: number | null | undefined): string | null {
  if (!until) return null;
  const date = new Date(until);
  return `${new Date(until).toDateString() === new Date().toDateString() ? "" : `${date.getMonth() + 1}월 ${date.getDate()}일 `}${date.getHours()}시 ${date.getMinutes()}분에 풀립니다`;
}
/** What 이어서 하기 does now (the gateway sends ONCE past the limit and records the person's decision). */
export const CONTINUE_LINE = "이어서 하기를 누르면 한도를 넘겨 이 요청을 한 번 보냅니다(허락 범위는 그대로이고, 다음 요청은 다시 한도를 봅니다). 여기까지를 누르면 일감을 여기서 마칩니다.";
export const CONTINUED = "한도를 넘겨 한 번 더 보냈습니다";
/** Steps a person sent past a limit just now (the card is gone once the step moves: the line stays a while). */
const continued = new Map<string, number>();
export const markContinued = (stepId: string) => { continued.set(stepId, Date.now()); };
export const wasContinued = (stepId: string, now = Date.now()) => { const at = continued.get(stepId); return at !== undefined && now - at < 10 * 60_000; };
