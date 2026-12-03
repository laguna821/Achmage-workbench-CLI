import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CREATOR_REENTRIES, CREATOR_REENTRY_LABEL, MORE_STEPS_QUESTION, NO_TOOL_LINE, PLAN_LADDER, PLAN_RUNG_LABEL, STEP_NATURE_LABEL, TODAY_QUESTION, type CreatorReentry, type WorkflowRun, type WorkflowStep } from "@workbench/contracts";
import type { HttpError } from "../errors.ts";
import { CREATOR_INSTRUCTIONS, CREATOR_MATERIAL, CREATOR_REDUCE_PART, CREATOR_REDUCE_VERSION, CREATOR_RESULT_PART, EARLIER_HEADING, REENTRY_PARTS, creatorBrief, creatorInstructions, creatorRequest } from "./creator.ts";
import { readDraft } from "./draft.ts";
import { gatewayBots, type GatewayBots } from "./gateway.ts";
import { REENTRY_APPROVED } from "./http.ts";
import { noTeamBlock, noTeamMarker, noTeamSpan } from "./no-team-note.ts";
import { questionKey } from "./plan-guard.ts";
import { cleanProvisionRigs, newDir, personProject, rig, AT as KIT_AT, type Rig } from "./provision-kit.ts";
import { NO_TEAM_REFUSAL, PROPOSAL_CHANGED } from "./service.ts";
import { AT, NOTE, botKit, cleanBotKits, draftJson, work } from "./test-kit.ts";
import { shapedJson } from "./plan-shape-kit.ts";

// The creator asks what to remove first (0.5.8 51d): the instruction text (product, every rule pinned), the material
// carrying what was already answered (rule 10), the guard that refuses a question asked twice (HC-17), a no-team answer
// (없애기 · 도구 하나) that is never provisioned and ends as a line in the project note, and the four re-entries, each
// reaching the engine with its paragraph and its material.

afterEach(async () => { cleanBotKits(); for (const { server, bots } of open.splice(0)) { bots.tool.close(); bots.provisions.close(); bots.runs.close(); bots.team.close(); await new Promise((done) => server.close(done)); } await cleanProvisionRigs(); });

const rejection = async (run: () => unknown): Promise<HttpError> => { try { await run(); } catch (error) { return error as HttpError; } throw new Error("not refused"); };

describe("the creator's instructions, 0.5.8 part (product text)", () => {
  const text = CREATOR_REDUCE_PART;
  it("is versioned on its own and comes after the 0.5.7 text, which stays word for word", () => {
    expect(CREATOR_REDUCE_VERSION).toBe(1);
    expect(text.split("\n")[0]).toBe("[없앨 것부터 · 크리에이터 안내 더하기 · 1판]");
    expect(text).toContain("위 안내는 그대로 지키고, 여기 적은 것을 더합니다.");
    for (const entrance of ["team", "repeat", null, undefined] as const) expect(creatorBrief(entrance)).toBe(`${CREATOR_INSTRUCTIONS}\n\n${CREATOR_REDUCE_PART}\n\n${CREATOR_RESULT_PART}`);
    // Entrance A (the expert creator, another unit's) is unchanged; the 0.5.7 function too.
    expect(creatorBrief("expert")).toBe(creatorInstructions("expert"));
    expect(creatorInstructions("team")).toBe(CREATOR_INSTRUCTIONS);
  });
  it("names the criterion: the way with the fewest steps a person must do, never cutting judgement, re-touching or handing over", () => {
    expect(text).toContain("같은 결과에 닿는 방법 가운데 사람이 직접 해야 하는 단계가 가장 적은 것을 고르세요");
    expect(text).toContain("사람이 판단하는 자리, 사람이 다시 손댈 수 있는 길, 다른 사람이 이어받을 수 있는 꼴은 줄이지 않습니다");
  });
  it("Z1: lifts the goal to the result first and shows it for correction", () => {
    expect(text).toContain("Z1. 목표를 결과로 올리기. 무엇보다 먼저 목표를 하는 일이 아니라 결과로 다시 적으세요");
    expect(text).toContain("누가 무엇을 알게 되는지, 무엇이 정해지거나 누구에게 건네지는지");
    expect(text).toContain("첫 답(\"제가 파악한 프로젝트\")의 맨 앞에 이 한 문장을 두고 \"목표를 이렇게 적어도 될까요?\"라고 물어 고칠 기회를 주세요");
    expect(text).toContain("goalAsResult");
  });
  it("Z2: asks how it is done today once; 모름 is an answer", () => {
    expect(text).toContain(`"${TODAY_QUESTION}"를 한 번만 물으세요`);
    expect(text).toContain("사람의 말 그대로 today에 적습니다");
    expect(text).toContain("모른다고 하면 \"unknown\"으로 적고 다시 묻지 마세요");
  });
  it("Z3: shows what can be removed or merged before proposing roles", () => {
    expect(text).toContain("역할을 나누기 전에, 지금 하는 단계 가운데 없앨 수 있는 것과 합칠 수 있는 것을 먼저 보이고 까닭을 한 줄씩 붙여 removed에 쓰세요");
  });
  it("Z4: the ladder from the cheapest, why a cheaper one does not do, and 팀이 필요 없습니다 as a whole answer", () => {
    expect(text).toContain(`답은 이 순서로 봅니다: ${PLAN_LADDER.map((rung) => `${PLAN_RUNG_LABEL[rung]}(${rung})`).join(" → ")}.`);
    expect(text).toContain("위 4번의 세 모양 앞에 더 싼 두 칸이 있는 것입니다");
    expect(text).toContain("더 싼 칸으로는 왜 안 되는지를 way.notCheaper에 한 줄로 적으세요");
    expect(text).toContain("\"팀이 필요 없습니다\"도 온전한 답입니다");
    expect(text).toContain("roles와 steps는 비우고, 팀 없이 어떻게 하는지 한 줄을 way.instead에 쓰세요");
    expect(text).toContain("프로젝트 노트에 \"이 일은 팀 없이: …\"로 남고, 팀은 만들어지지 않습니다");
  });
  it("Z5: asks the 쓰임 and lets it set how far to dig", () => {
    expect(text).toContain("한 번 쓰고 끝내는지(once), 되풀이하는지(repeated), 남에게 넘기거나 바깥으로 내보내는지(handed)");
    expect(text).toContain("once이면 질문은 한 차례만 하고 계획은 짧게(단계 세 개 안팎) 씁니다. repeated나 handed이면 온전한 계획을 씁니다.");
  });
  it("Z6: every step its nature and its why; a rule step names its tool or says 도구 없음", () => {
    for (const nature of ["rule", "criteria", "judgement"] as const) expect(text).toContain(`${STEP_NATURE_LABEL[nature]}(${nature})`);
    expect(text).toContain("rule 단계는 엔진이 손으로 하지 말고 도구가 하게 하세요");
    expect(text).toContain(`{ "kind": "none" }(${NO_TOOL_LINE})`);
    expect(text).toContain("모든 단계에 why(이 단계가 무엇을 막으려고 있는가)를 한 줄로 쓰세요");
    expect(text).toContain(MORE_STEPS_QUESTION);
  });
  it("Z7: never asks what the record, an earlier answer or an earlier card already answered", () => {
    expect(text).toContain("기록, 앞의 답, 앞의 카드가 이미 답한 것은 다시 묻지 마세요");
    expect(text).toContain("첫 요청의 「앞에서 이미 답한 것」");
    expect(text).toContain("이미 답한 질문을 다시 내면 도구가 그 계획을 받지 않습니다");
  });
  it("rule 9: every rule says what it is there to prevent", () => {
    const rules = text.split("\n").filter((line) => /^Z\d\. /.test(line));
    expect(rules.map((line) => line.slice(0, 2))).toEqual(["Z1", "Z2", "Z3", "Z4", "Z5", "Z6", "Z7"]);
    for (const line of rules) expect(line).toMatch(/\(막으려는 것: [^)]+\)$/);
    for (const entrance of CREATOR_REENTRIES) expect(REENTRY_PARTS[entrance]).toMatch(/\(막으려는 것: [^)]+\)$/);
  });
  it("documents the new fields for propose, and offers no approve or create", () => {
    for (const field of ["goalAsResult", "use: \"once\" | \"repeated\" | \"handed\"", "today: [사람이 말한 지금의 단계] | \"unknown\"", "removed: [{ \"what\", \"how\": \"removed\" | \"merged\", \"why\", \"into\"", "way: { \"rung\": \"remove\" | \"tool\" | \"skill\" | \"team\" | \"expert\"", "\"nature\": \"rule\" | \"criteria\" | \"judgement\""]) expect(text).toContain(field);
    expect(creatorBrief("team")).not.toMatch(/workbench-bot (approve|create)/);
  });
  it("each re-entry adds its own paragraph after the 0.5.8 part", () => {
    for (const entrance of CREATOR_REENTRIES) {
      expect(creatorBrief(entrance)).toBe(`${CREATOR_INSTRUCTIONS}\n\n${CREATOR_REDUCE_PART}\n\n${CREATOR_RESULT_PART}\n\n${REENTRY_PARTS[entrance]}`);
      expect(REENTRY_PARTS[entrance].split("\n")[0]).toBe(`[다시 불려 옴 · ${({ amend: "남은 계획 고치기", reframe: "질문을 바꾼다", shorten: "다음에는 더 짧게", "tools-changed": "도구가 바뀜" } as const)[entrance]} · 1판]`);
    }
    expect(REENTRY_PARTS.amend).toContain("끝난 단계는 다시 돌리지 않습니다");
    expect(REENTRY_PARTS.amend).toContain("승인한 판을 돌고 있는 팀에 넣는 일은 당신이 하지 않습니다");
    expect(REENTRY_PARTS.reframe).toContain("같은 방법으로 네 번째 시도를 하는 계획을 쓰지 마세요");
    expect(REENTRY_PARTS.reframe).toContain("먼저 그 단계의 목표를 결과로 다시 적어 보여 주고");
    expect(REENTRY_PARTS.reframe).toContain("그 결과에 닿는 다른 길을 내세요");
    expect(REENTRY_PARTS.shorten).toContain("빼기 / 합치기 / 도구나 스킬로 바꾸기 / 그대로");
    expect(REENTRY_PARTS.shorten).toContain("사람이 새 판을 승인하기 전에는 지금 계획이 그대로입니다");
    expect(REENTRY_PARTS["tools-changed"]).toContain("「무엇을 막으려고 있는가」를 보고, 바뀐 도구로 이제 필요 없어진 것은 빼거나 합친 새 계획을 쓰세요");
  });
});

describe("the material carries what was already answered (rule 10)", () => {
  it("creatorRequest: the earlier answers in their own section, inside the material frame; none → the 0.5.7 shape", () => {
    const base = { entrance: "team" as const, work: work("w-hnmr", "HNMR 재도전 준비"), note: NOTE, documents: [], tabs: [], skills: [], scrub: (value: string) => value };
    expect(creatorRequest(base)).not.toContain(EARLIER_HEADING);
    const text = creatorRequest({ ...base, earlier: { questions: [{ text: "업체 회신은 누가 받나요?", answer: "제가 메일로 받습니다" }], today: ["메일을 연다", "표를 고친다"], use: "repeated", goalAsResult: "업체가 고칠 것을 안다", cards: [{ title: "범위 밖 명령", decision: "이번만 허용" }] } });
    const material = text.slice(text.indexOf(CREATOR_MATERIAL));
    expect(material).toContain([
      EARLIER_HEADING,
      "- 결과로 적은 목표: 업체가 고칠 것을 안다",
      "- 쓰임: 되풀이",
      `- 「${TODAY_QUESTION}」 → 메일을 연다 / 표를 고친다`,
      "- 「업체 회신은 누가 받나요?」 → 제가 메일로 받습니다",
      "- 카드 「범위 밖 명령」에서 정한 것 → 이번만 허용",
    ].join("\n"));
    expect(text.trim().endsWith("<<<자료 끝>>>")).toBe(true);
  });

  it("a second creator for the same project reads the first one's answers", async () => {
    const kit = botKit();
    const first = await kit.service.startCreator({ entrance: "team", workId: "w-hnmr" });
    await kit.service.propose(first.session.id, JSON.stringify(shapedJson()));
    kit.service.answer(first.proposal.id, { questionId: "end", answer: "요청서 준비까지" });
    const second = await kit.service.startCreator({ entrance: "repeat", sessionId: "s-done" });
    const engineText = kit.sent.find((entry) => entry.sessionId === second.session.id)!.engineText;
    expect(engineText).toContain(EARLIER_HEADING);
    expect(engineText).toContain("- 「이번 목표는 요청서 준비까지인가요, 업체의 수정 완료 확인까지인가요?」 → 요청서 준비까지");
    expect(engineText).toContain(`- 「${TODAY_QUESTION}」 → 회신 메일을 연다 / 요청표를 연다`);
  });
});

describe("HC-17: the second round does not repeat a question (rule 10 at propose time; D5 / D6)", () => {
  const question = (id: string, text: string, answer?: string) => ({ id, text, recommended: "권장", ...(answer ? { answer } : {}) });
  const ENDQ = "이번 목표는 요청서 준비까지인가요, 업체의 수정 완료 확인까지인가요?";
  const open = (kit: ReturnType<typeof botKit>, id: string) => kit.store.bots.current(id)!.revision.openQuestions;

  it("within a plan: the person's answer stays when the creator rewords only spacing, case or the closing mark (D5), under any id", async () => {
    const kit = botKit();
    const { proposal, session } = await kit.service.startCreator({ entrance: "team", workId: "w-hnmr" });
    await kit.service.propose(session.id, JSON.stringify(draftJson()));
    kit.service.answer(proposal.id, { questionId: "end", answer: "요청서 준비까지" });
    const again = await kit.service.propose(session.id, JSON.stringify(draftJson({ openQuestions: [question("end2", "이번 목표는  요청서 준비까지인가요, 업체의 수정 완료 확인까지인가요")] })));
    expect(again.code).toBe(0);
    expect(open(kit, proposal.id)[0]).toMatchObject({ id: "end2", answer: "요청서 준비까지", answeredBy: "person" });
    // The 0.5.7 way still holds: the same question (same id and text) left open is filled with the person's answer.
    const same = await kit.service.propose(session.id, JSON.stringify(draftJson()));
    expect(same.code).toBe(0);
    expect(open(kit, proposal.id)[0]).toMatchObject({ answer: "요청서 준비까지", answeredBy: "person" });
  });

  it("the rule cannot tell (same id, other words): the question stays open, the earlier answer beside it", async () => {
    const kit = botKit();
    const { proposal, session } = await kit.service.startCreator({ entrance: "team", workId: "w-hnmr" });
    await kit.service.propose(session.id, JSON.stringify(draftJson()));
    kit.service.answer(proposal.id, { questionId: "end", answer: "요청서 준비까지" });
    const reworded = await kit.service.propose(session.id, JSON.stringify(draftJson({ openQuestions: [question("end", "어디까지 하면 이번 일이 끝난 것으로 볼까요?")] })));
    expect(reworded.code).toBe(0);
    expect(reworded.stdout).toContain("앞에서 답한 질문과 말이 달라진 질문 1개는 열어 두고, 사람에게 전의 답을 함께 보여 줍니다.");
    expect(open(kit, proposal.id)[0]).toEqual({ id: "end", text: "어디까지 하면 이번 일이 끝난 것으로 볼까요?", recommended: "권장", earlierAnswer: "요청서 준비까지" });
    expect((await kit.service.view(proposal.id)).plan).toContain("- 어디까지 하면 이번 일이 끝난 것으로 볼까요? 권장: 권장. 전에 이렇게 답하셨습니다: 요청서 준비까지");
    // A genuinely new question stays open, with nothing beside it.
    await kit.service.propose(session.id, JSON.stringify(draftJson({ openQuestions: [question("pdf", "첨부 PDF도 대조할까요?")] })));
    expect(open(kit, proposal.id)[0]).toEqual({ id: "pdf", text: "첨부 PDF도 대조할까요?", recommended: "권장" });
  });

  it("across plans of a project, and 지금은 어떻게 once it is known: filled from the record (D6), counted in the tool's answer", async () => {
    const kit = botKit();
    const first = await kit.service.startCreator({ entrance: "team", workId: "w-hnmr" });
    await kit.service.propose(first.session.id, JSON.stringify(shapedJson()));
    kit.service.answer(first.proposal.id, { questionId: "end", answer: "요청서 준비까지" });
    const second = await kit.service.startCreator({ entrance: "tools-changed", workId: "w-hnmr", lines: ["검토 역할의 엔진이 Codex에서 Claude로 바뀜"] });
    const asked = await kit.service.propose(second.session.id, JSON.stringify(shapedJson({ openQuestions: [question("end", `${ENDQ.toUpperCase()}`), question("today", "지금은 이 일을 어떻게 하시나요")] })));
    expect(asked.code).toBe(0);
    expect(asked.stdout).toContain("이미 답한 질문 2개는 묻지 않고 그 답으로 채웠습니다(기록에서 확인). 다시 묻지 마세요.");
    expect(open(kit, second.proposal.id)).toEqual([
      { id: "end", text: ENDQ, recommended: "권장", answer: "요청서 준비까지", answeredBy: "record" },
      { id: "today", text: "지금은 이 일을 어떻게 하시나요", recommended: "권장", answer: "회신 메일을 연다 / 요청표를 연다 / 항목마다 손으로 대조한다 / 대조표를 한글로 옮긴다 / 업체에 보낼 글을 쓴다", answeredBy: "record" },
    ]);
    const plan = (await kit.service.view(second.proposal.id)).plan!;
    expect(plan).toContain(`- (답함) ${ENDQ} → 요청서 준비까지 (기록에서 확인: 앞에서 답하신 것)`);
    // Nothing left open: the plan can be approved without 그대로 진행.
    expect(kit.service.approve(second.proposal.id, kit.store.bots.current(second.proposal.id)!.revision.hash).state).toBe("approved");
  });

  it("쓰임 once: one round of questions; repeated: more may follow", async () => {
    for (const use of ["once", "repeated"] as const) {
      const kit = botKit();
      const { proposal, session } = await kit.service.startCreator({ entrance: "team", workId: "w-hnmr" });
      await kit.service.propose(session.id, JSON.stringify(shapedJson({ use })));
      kit.service.answer(proposal.id, { questionId: "end", answer: "요청서 준비까지" });
      const more = await kit.service.propose(session.id, JSON.stringify(shapedJson({ use, openQuestions: [{ ...(draftJson().openQuestions as object[])[0], answer: "요청서 준비까지" }, question("pdf", "첨부 PDF도 대조할까요?")] })));
      if (use === "once") {
        expect(more.code).toBe(1);
        expect(more.stderr).toContain("- openQuestions[1]: 한 번 쓰고 끝낼 일(쓰임: 한 번 쓰고 끝)이라 질문은 한 차례만 합니다. 남은 것은 권장안대로 계획에 쓰세요.");
      } else expect(more.code).toBe(0);
    }
  });

  it("compares questions as unit 51a does: NFC, spaces, case and the closing marks folded — nothing else", () => {
    expect(questionKey("지금은 이 일을 어떻게 하시나요?")).toBe(questionKey("  지금은  이 일을 어떻게 하시나요…!"));
    expect(questionKey("Use PDF?")).toBe(questionKey("use pdf"));
    expect(questionKey("가".normalize("NFD"))).toBe(questionKey("가"));
    expect(questionKey("지금은 이 일을 어떻게 하시나요?")).not.toBe(questionKey("지금은 이 일을, 어떻게 하시나요?"));
  });
});

describe("a no-team answer (없애기 · 도구 하나): never provisioned, a line in the project note", () => {
  const noTeam = () => draftJson({ roles: [], steps: [], openQuestions: [], goalAsResult: "학과가 이번 학기 결정을 안다", today: ["매주 회의를 연다", "회의록을 쓴다", "회의록을 돌린다"], removed: [{ what: "주간 회의", how: "removed", why: "정할 것이 없는 회의입니다" }], way: { rung: "remove", why: "회의에서 정할 것이 없습니다", instead: "결정 메모 한 장을 학과 게시판에 올립니다" } });

  it("propose takes it; the plan says 팀이 필요 없습니다; approving is refused; 이대로 받기 is bound to the hash and gives no provisioning id", async () => {
    const written: string[] = [];
    const kit = botKit();
    (kit.service as unknown as { options: { writeNoTeam: unknown } }).options.writeNoTeam = (_work: unknown, entry: { line: string }) => { written.push(entry.line); return { written: true, problem: null }; };
    const { proposal, session } = await kit.service.startCreator({ entrance: "team", workId: "w-hnmr" });
    const first = await kit.service.propose(session.id, JSON.stringify(noTeam()));
    expect(first.code).toBe(0);
    expect(first.stdout).toContain("- 됨: 팀 없이 끝나는 답");
    const old = kit.store.bots.current(proposal.id)!.revision.hash;
    await kit.service.propose(session.id, JSON.stringify({ ...noTeam(), why: "회의를 줄이자는 이야기가 나왔습니다." }));
    const hash = kit.store.bots.current(proposal.id)!.revision.hash;
    const view = await kit.service.view(proposal.id);
    expect(view.plan).toContain("**팀이 필요 없습니다.**");
    expect(view.plan).toContain("이 일은 팀 없이: 결정 메모 한 장을 학과 게시판에 올립니다");
    const refused = await rejection(() => kit.service.approve(proposal.id, hash));
    expect([refused.status, refused.message]).toEqual([409, NO_TEAM_REFUSAL]);
    expect((await rejection(() => kit.service.acceptNoTeam(proposal.id, old))).message).toBe(PROPOSAL_CHANGED);
    const taken = kit.service.acceptNoTeam(proposal.id, hash);
    expect(taken).toEqual({ proposalId: proposal.id, hash, state: "approved", line: "이 일은 팀 없이: 결정 메모 한 장을 학과 게시판에 올립니다", written: true, problem: null });
    expect(kit.store.bots.record(proposal.id)).toMatchObject({ state: "approved", approvedHash: hash, provisionId: null });
    expect(kit.service.acceptNoTeam(proposal.id, hash)).toEqual(taken);
    expect(written).toEqual([taken.line, taken.line]);
  });

  it("a team plan is not taken this way", async () => {
    const kit = botKit();
    const { proposal, session } = await kit.service.startCreator({ entrance: "team", workId: "w-hnmr" });
    await kit.service.propose(session.id, JSON.stringify(draftJson({ openQuestions: [] })));
    const refused = await rejection(() => kit.service.acceptNoTeam(proposal.id, kit.store.bots.current(proposal.id)!.revision.hash));
    expect([refused.status, refused.message]).toEqual([409, "팀을 꾸리는 계획입니다. 승인으로 진행해 주세요."]);
  });

  it("the note block: its own heading, a hidden marker, the line; added once, nothing replaced", () => {
    const entry = { proposalId: "p-1", hash: "a".repeat(64), line: "이 일은 팀 없이: 메모 한 장", title: "주간 회의 정리" };
    expect(noTeamBlock(entry)).toBe(`## 팀 없이 · 주간 회의 정리\n${noTeamMarker("p-1", "a".repeat(64))}\n이 일은 팀 없이: 메모 한 장\n`);
    const text = "# 노트\n\n내가 쓴 말.";
    const span = noTeamSpan(text, entry)!;
    const after = text.slice(0, span.start) + span.replacement + text.slice(span.end);
    expect(after).toBe(`# 노트\n\n내가 쓴 말.\n\n${noTeamBlock(entry)}`);
    expect(noTeamSpan(after, entry)).toBeNull();
  });
});

// ── the re-entries, with a run in the store ────────────────────────────────────────────────────────

function aRun(kit: ReturnType<typeof botKit>, state: WorkflowRun["state"] = "running"): { run: WorkflowRun; step: WorkflowStep } {
  const runId = randomUUID();
  const step = (seq: number, over: Partial<WorkflowStep>): WorkflowStep => ({ id: `${runId}-s${seq}`, runId, seq, memberId: `m${seq}`, kind: "work", instruction: `${seq}번 일`, handsOver: [], state: "pending", attempt: 1, commandId: null, sessionId: null, waiting: null, outputs: [], summary: null, verdict: null, startedAt: null, endedAt: null, ...over });
  const steps = [
    step(1, { role: "자료 점검", instruction: "최신 회신 한 건으로 요청표 세 항목을 대조합니다", state: "verified", outputs: [{ path: "대조표.md", artifactId: null, sha256: null, handover: true } as WorkflowStep["outputs"][number]], summary: "세 항목 중 둘이 맞습니다" }),
    step(2, { role: "변환", instruction: "대조표를 HWPX로 바꿉니다", handsOver: ["요청서.hwpx"], state: "waiting_person", attempt: 3, problem: "같은 표가 세 번 깨졌습니다" }),
  ];
  const run: WorkflowRun = { id: runId, workId: "w-hnmr", teamId: "t-1", proposalId: null, title: "HNMR 수정 요청서", goal: "재신청 요청서를 완성한다", doneCriteria: [], state, steps, createdAt: AT, updatedAt: AT, endedAt: null };
  kit.store.bots.runs.addRun(run);
  for (const [index, checked] of ["표의 셀이 겹쳤습니다", "셀 병합이 풀렸습니다", "글자가 겹쳤습니다"].entries()) {
    kit.store.bots.runs.addEntry({ id: randomUUID(), workId: "w-hnmr", runId, stepId: steps[1]!.id, kind: "failed", actor: null, who: "변환(팀원)", title: `${index + 1}번째 변환`, checked, judgement: null, decision: null, next: null, evidence: [], at: AT + index }, null);
  }
  kit.store.bots.runs.addEntry({ id: randomUUID(), workId: "w-hnmr", runId, stepId: steps[0]!.id, kind: "decided", actor: { kind: "person" }, who: "사람", title: "범위 밖 명령", checked: "", judgement: null, decision: "이번만 허용", next: null, evidence: [], at: AT + 9 }, null);
  return { run, step: steps[1]! };
}

describe("the creator called back: each entrance reaches the engine with its paragraph and its material", () => {
  const start = async (kit: ReturnType<typeof botKit>, entrance: CreatorReentry, over: Record<string, unknown>) => {
    const started = await kit.service.startCreator({ entrance, ...over });
    const sent = kit.sent.find((entry) => entry.sessionId === started.session.id)!;
    return { ...started, sent, record: kit.store.bots.record(started.proposal.id)! };
  };
  const framed = (text: string) => text.slice(text.indexOf(CREATOR_MATERIAL));

  it("amend: the run so far, the decisions on its cards; the mark; the creator conversation", async () => {
    const kit = botKit();
    const { run } = aRun(kit);
    const { sent, record, session } = await start(kit, "amend", { runId: run.id });
    expect(record).toMatchObject({ entrance: "amend", workId: "w-hnmr", state: "interviewing", reentry: { runId: run.id, stepId: null, teamId: "t-1", proposalId: null } });
    expect(session.creator?.proposalId).toBe(record.id);
    expect(session.purpose).toBe("남은 계획 고치기");
    expect(sent.text).toBe("남은 계획 고치기: 크리에이터를 다시 부릅니다.");
    expect(sent.engineText.split("\n")[0]).toBe("[다시 불려 옴 · 입구: 남은 계획 고치기] 프로젝트 「HNMR 재도전 준비」");
    const material = framed(sent.engineText);
    expect(material).toContain("## 지금까지의 실행 「HNMR 수정 요청서」 · 작업 중");
    expect(material).toContain("- 1. 자료 점검 · 확인됨 — 최신 회신 한 건으로 요청표 세 항목을 대조합니다\n  - 남긴 것: 대조표.md\n  - 요약: 세 항목 중 둘이 맞습니다");
    expect(material).toContain("- 2. 변환 · 사람 기다림 · 3번째 시도 — 대조표를 HWPX로 바꿉니다");
    expect(material).toContain("- 카드 「범위 밖 명령」에서 정한 것 → 이번만 허용");
    expect(material).toContain("## 프로젝트 노트");
    expect(sent.engineText.trim().endsWith("<<<자료 끝>>>")).toBe(true);
  });

  it("reframe: the step, its goal and what failed three times", async () => {
    const kit = botKit();
    const { run, step } = aRun(kit);
    const { sent, record } = await start(kit, "reframe", { runId: run.id, stepId: step.id });
    expect(record.reentry).toMatchObject({ runId: run.id, stepId: step.id });
    const material = framed(sent.engineText);
    expect(material).toContain([
      "## 막힌 단계: 2. 변환",
      "- 하던 일: 대조표를 HWPX로 바꿉니다",
      "- 이 단계의 목표: 넘길 것: 요청서.hwpx · 일감의 목표: 재신청 요청서를 완성한다",
      "- 시도한 횟수: 3",
      "- 실패 1: 1번째 변환: 표의 셀이 겹쳤습니다",
      "- 실패 2: 2번째 변환: 셀 병합이 풀렸습니다",
      "- 실패 3: 3번째 변환: 글자가 겹쳤습니다",
      "- 실패 4: 지금의 문제: 같은 표가 세 번 깨졌습니다",
    ].join("\n"));
  });

  it("shorten: the material the caller hands in", async () => {
    const kit = botKit();
    const { sent } = await start(kit, "shorten", { workId: "w-hnmr", lines: ["2번 단계는 세 번 모두 사람이 손대지 않고 지나갔습니다", "검토 카드에 세 번 모두 「그대로」라고 답했습니다"] });
    expect(framed(sent.engineText)).toContain("## 이번 실행에서 넘겨받은 기록\n- 2번 단계는 세 번 모두 사람이 손대지 않고 지나갔습니다\n- 검토 카드에 세 번 모두 「그대로」라고 답했습니다");
  });

  it("tools-changed: what changed", async () => {
    const kit = botKit();
    const { sent } = await start(kit, "tools-changed", { workId: "w-hnmr", lines: ["검토 역할의 엔진: Codex → Claude"] });
    expect(framed(sent.engineText)).toContain("## 바뀐 것\n- 검토 역할의 엔진: Codex → Claude");
    expect(framed(sent.engineText)).toContain("## 승인된 계획(작전지도)\n(승인된 계획이 없습니다)");
  });

  it("refuses what it cannot start from, with a line", async () => {
    const kit = botKit();
    const { run } = aRun(kit, "done");
    const cases: [Record<string, unknown>, number, string][] = [
      [{ entrance: "amend" }, 400, "어느 실행인지(runId) 알려 주세요."],
      [{ entrance: "amend", runId: "nope" }, 404, "실행을 찾지 못했습니다."],
      [{ entrance: "amend", runId: run.id }, 409, "끝난 실행에는 고칠 남은 계획이 없습니다. 「더 짧게」나 새 팀 꾸리기를 써 주세요."],
      [{ entrance: "reframe", runId: run.id, stepId: "nope" }, 404, "그 단계를 찾지 못했습니다."],
      [{ entrance: "shorten", workId: "w-hnmr" }, 400, "넘겨줄 기록(lines)이 없습니다. 이번 실행에서 무엇이 짧아질 수 있는지 한 줄 이상 넘겨 주세요."],
      [{ entrance: "tools-changed", workId: "w-old" }, 409, "보관한 프로젝트에서는 시작할 수 없습니다."],
      [{ entrance: "tools-changed", workId: "w-home" }, 409, "메신저 자리에서는 팀을 꾸리지 않습니다. 프로젝트에서 시작해 주세요."],
    ];
    for (const [input, status, message] of cases) {
      const error = await rejection(() => kit.service.startCreator(input as never));
      expect([error.status, error.message], JSON.stringify(input)).toEqual([status, message]);
    }
    expect(kit.store.bots.list("w-hnmr")).toHaveLength(0);
  });

  it("a newer re-entry of the same kind supersedes the open one; other kinds stay", async () => {
    const kit = botKit();
    const a = await start(kit, "tools-changed", { workId: "w-hnmr" });
    const b = await start(kit, "shorten", { workId: "w-hnmr", lines: ["x"] });
    const c = await start(kit, "tools-changed", { workId: "w-hnmr" });
    expect([kit.store.bots.record(a.proposal.id)!.state, kit.store.bots.record(b.proposal.id)!.state, kit.store.bots.record(c.proposal.id)!.state]).toEqual(["superseded", "interviewing", "interviewing"]);
    expect(CREATOR_REENTRY_LABEL["tools-changed"]).toBe("도구가 바뀐 뒤 다시 보기");
  });
});

// ── the routes, through the gateway's own wiring ──────────────────────────────────────────────────

const open: { server: Server; bots: GatewayBots }[] = [];
async function serve(r: Rig) {
  const bots = gatewayBots({ dataDir: join(r.dir, "data"), store: r.store, bus: r.bus, manager: r.manager, projects: r.projects, scrub: (text) => text, hide: () => undefined });
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    bots.http(req, res, url).then((handled) => { if (!handled) { res.writeHead(404); res.end(); } }, (error: unknown) => {
      const e = error as HttpError;
      res.writeHead(e.status ?? 500, { "content-type": "application/json" });
      res.end(JSON.stringify({ code: e.code, message: e.message }));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  open.push({ server, bots });
  const port = (server.address() as { port: number }).port;
  return async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
}
function written(r: Rig, workId: string, entrance: "team" | CreatorReentry, json: Record<string, unknown>) {
  const read = readDraft(json, { workId, scrub: (text) => text });
  if (!read.ok) throw new Error(read.errors.join("\n"));
  const id = randomUUID();
  r.store.bots.create({ id, workId, entrance, state: "interviewing", at: KIT_AT });
  const { revision } = r.store.bots.append(id, read.draft, [], { kind: "person" }, KIT_AT, () => undefined);
  return { id, hash: revision.hash };
}

describe("/api/bots: 이대로 받기 and a re-entry's approval", () => {
  it("accept writes the line into the project note once; approve and provision are refused for it", async () => {
    const r = rig(newDir());
    const { work, path, text } = personProject(r);
    const call = await serve(r);
    const p = written(r, work.id, "team", draftJson({ roles: [], steps: [], openQuestions: [], way: { rung: "tool", why: "변환기 하나면 됩니다", notCheaper: "형식을 바꾸는 일은 없앨 수 없습니다", instead: "요청표를 HWPX 변환기로 한 번에 바꿉니다" } }));
    const approve = await call("POST", `/api/bots/proposals/${p.id}/approve`, { hash: p.hash });
    expect([approve.status, approve.body.message]).toEqual([409, NO_TEAM_REFUSAL]);
    const accepted = await call("POST", `/api/bots/proposals/${p.id}/accept`, { hash: p.hash });
    expect(accepted.status).toBe(200);
    expect(accepted.body).toMatchObject({ state: "approved", written: true, problem: null, line: "이 일은 팀 없이: 요청표를 HWPX 변환기로 한 번에 바꿉니다" });
    const after = readFileSync(path, "utf8");
    expect(after.startsWith(text.trimEnd())).toBe(true);
    expect(after).toContain(`## 팀 없이 · HNMR 수정 요청서 준비 팀\n${noTeamMarker(p.id, p.hash)}\n이 일은 팀 없이: 요청표를 HWPX 변환기로 한 번에 바꿉니다\n`);
    expect((await call("POST", `/api/bots/proposals/${p.id}/accept`, { hash: p.hash })).body).toEqual(accepted.body);
    expect(readFileSync(path, "utf8")).toBe(after);
    const provision = await call("POST", `/api/bots/proposals/${p.id}/provision`, {});
    expect([provision.status, provision.body.message]).toEqual([409, NO_TEAM_REFUSAL]);
    expect(r.store.bots.provisions.liveTeam(work.id) ?? null).toBeNull();
  });

  it("a re-entry's revision is approved, bound to its hash, and not provisioned", async () => {
    const r = rig(newDir());
    const { work } = personProject(r);
    const call = await serve(r);
    const p = written(r, work.id, "amend", draftJson({ openQuestions: [] }));
    const approved = await call("POST", `/api/bots/proposals/${p.id}/approve`, { hash: p.hash });
    expect(approved.status).toBe(200);
    // 0.5.8 55a: the amend unit takes the approval (no team for this project here: kept as a record, nothing made).
    expect(approved.body).toMatchObject({ state: "approved", hash: p.hash, provision: null });
    expect(String(approved.body.provisionProblem)).toContain("기록으로만 남깁니다");
    const provision = await call("POST", `/api/bots/proposals/${p.id}/provision`, {});
    expect([provision.status, provision.body.message]).toEqual([409, REENTRY_APPROVED]);
    const started = await call("POST", "/api/bots/creators", { entrance: "pray", workId: work.id });
    expect([started.status, started.body.message]).toEqual([400, "입구는 team, repeat, expert, amend, reframe, shorten, tools-changed 중 하나입니다."]);
  });
});
