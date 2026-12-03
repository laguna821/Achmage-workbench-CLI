import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { GrantDraft, PermissionRequest } from "@workbench/contracts";
import { formatted } from "../channels/format.ts";
import { guardDecision } from "../pkm-guard.ts";
import { readDraft } from "./draft.ts";
import { GrantBroker } from "./grant-broker.ts";
import { cleanOfferKits, creatorProposes, expertWithCase, offerKit, pairOn, pressOn, readyDraft, sessionsIn, settleOffers, type OfferKit } from "./offer-kit.ts";
import { NARROW_LABEL, OFFER_LABEL, READ_TOOLS, caseNoticeText, flattenLinks, grantLine, narrowChoices, narrowGrant, offerText, outsideLine, plainPlan, toolClasses, type NarrowChoice } from "./offer-text.ts";
import { draftJson } from "./test-kit.ts";

// The security round of 0.5.7 D2 (ux/reviews/transport-offers-057-security-review.md): findings 4, 5 and 9, the
// reviewer's open question on a lent conversation after its team is disbanded, and the scrubber on every engine word.

afterEach(cleanOfferKits);

// ── finding 4: no link with a hidden address ──────────────────────────────────────────────────────

const URL_ = "https://evil.example/approve";
const LABEL = "여기를 눌러 승인 화면 열기";
/** Every link form a messenger or a Markdown reader could turn into a clickable label with its address hidden. */
const FORMS: [string, string, boolean][] = [
  ["inline", `[${LABEL}](${URL_})`, true],
  ["inline with title", `[${LABEL}](${URL_} "공식")`, true],
  ["inline angle", `[${LABEL}](<${URL_}>)`, true],
  ["image", `![${LABEL}](${URL_})`, true],
  ["reference", `[${LABEL}][승인]`, false],
  ["reference + definition", `[${LABEL}][r] [r]: ${URL_}`, true],
  ["autolink", `<${URL_}>`, true],
  ["html anchor", `<a href="${URL_}">${LABEL}</a>`, true],
  ["html anchor single", `<a href='${URL_}' target=_blank>${LABEL}</a>`, true],
  ["slack", `<${URL_}|${LABEL}>`, true],
  ["telegram scheme", `[${LABEL}](tg://resolve?domain=evil)`, false],
  ["bare", `${LABEL} ${URL_}`, true],
];

describe("finding 4 — flattenLinks and the plain plan (generated: link forms)", () => {
  it.each(FORMS)("%s: the address is visible next to the label; no link syntax that hides it remains", (_name, form, hasUrl) => {
    const flat = flattenLinks(`앞 ${form} 뒤`);
    if (hasUrl) expect(flat).toContain(URL_);
    expect(flat).not.toMatch(/\]\(|<a\b|<https?:[^>]*\|/i);
    // The plain plan: whatever the chat's reader takes as a link gets its address after its label; sent as plain text.
    const plan = plainPlan(`## 작전지도\n\n- ${form}\n\n| 역할 | 맡길 책임 |\n| --- | --- |\n| 자료 점검 | ${form} |\n`, (text) => text);
    if (hasUrl) expect(plan).toContain(URL_);
    for (const kind of ["telegram", "slack"] as const) {
      // What the core would make of the plain text for each messenger: the plain path makes no marks at all.
      const shown = formatted(plan, (text) => text, kind === "slack" ? { tables: "pre" } : {});
      const links = (shown.marks ?? []).filter((mark) => mark.type === "link" && mark.url);
      for (const link of links) expect(shown.text).toContain(link.url!);
    }
  });
});

const PLACES = ["title", "why", "goal", "understanding", "criterion", "duty", "reads", "leaves", "humanDecides", "instruction", "handsOver"] as const;
function draftWith(place: (typeof PLACES)[number], value: string) {
  const draft = readyDraft() as Record<string, unknown>;
  const roles = draft.roles as Record<string, unknown>[], steps = draft.steps as Record<string, unknown>[];
  switch (place) {
    case "title": draft.title = value.slice(0, 120); break;
    case "why": draft.why = value; break;
    case "goal": draft.goal = value; break;
    case "understanding": (draft.understanding as Record<string, unknown>[])[1]!.text = value; break;
    case "criterion": (draft.doneCriteria as string[])[0] = value; break;
    case "instruction": steps[0]!.instruction = value; break;
    case "handsOver": steps[0]!.handsOver = [value.slice(0, 200)]; break;
    default: roles[0]![place] = value;
  }
  return draft;
}

async function phones(): Promise<{ kit: OfferKit; creator: string }> {
  const kit = await offerKit({ slack: true });
  await pairOn(kit, kit.telegram);
  await pairOn(kit, kit.slack!, "U0PERSON");
  const { entry } = expertWithCase(kit);
  await settleOffers(kit);
  const result = await kit.offers.propose(entry.id, { into: "new" });
  await settleOffers(kit);
  return { kit, creator: result.session!.id };
}

describe("finding 4 — through the real channel core, both messengers (generated: forms × places)", () => {
  it(`계획 보기 and the proposal message never carry a link whose address is hidden (${FORMS.length} forms × ${PLACES.length} places)`, async () => {
    const { kit, creator } = await phones();
    for (const [name, form, hasUrl] of FORMS) {
      for (const place of PLACES) {
        await creatorProposes(kit, creator, draftWith(place, `${place} ${form}`));
        for (const [adapter, user] of [[kit.telegram, "555"], [kit.slack!, "U0PERSON"]] as const) {
          const message = adapter.sent.filter((entry) => /^이런 프로젝트를 만들까요\?/.test(entry.out.text)).at(-1)!;
          await pressOn(kit, adapter, OFFER_LABEL.view, { userId: user, messageId: message.messageId, token: adapter.buttonOf(OFFER_LABEL.view, user).token });
          const plan = adapter.sent.at(-1)!.out;
          const where = `${name} @ ${place} → ${adapter.kind}`;
          expect(plan.markdown, where).toBeFalsy();
          expect((plan.marks ?? []).filter((mark) => mark.url), where).toEqual([]);
          if (hasUrl) expect(plan.text, where).toContain(URL_);
          expect(plan.text, where).not.toMatch(/\]\(https|<a\b|<https?:[^>]*\|/i);
          for (const out of [message.out]) {
            expect((out.marks ?? []).filter((mark) => mark.url), where).toEqual([]);
            expect(out.text, where).not.toMatch(/\]\(https|<a\b|<https?:[^>]*\|/i);
          }
        }
      }
    }
  }, 240_000);

  it("the case notice flattens a link in the case's title and summary; every text passes the credential scrubber", () => {
    const scrub = (text: string) => text.replaceAll("sk-SECRET", "[숨김]");
    const text = caseNoticeText({ title: `회신 <${URL_}|열기> sk-SECRET`, summary: `요약 [${LABEL}](${URL_}) sk-SECRET`, impact: "high", deadline: null }, "전문가 [이름](https://x.example)", scrub);
    expect(text).toContain(`${LABEL} (${URL_})`);
    expect(text).toContain(`열기 (${URL_})`);
    expect(text).toContain("이름 (https://x.example)");
    expect(text).not.toContain("sk-SECRET");
    const read = readDraft(readyDraft({ title: `제목 [${LABEL}](${URL_})` }), { workId: null, scrub: (value) => value });
    if (!read.ok) throw new Error(read.errors.join("\n"));
    const message = offerText({ revision: { ...read.draft, why: "왜 sk-SECRET", goal: "목표 sk-SECRET" }, number: 1, case: null, finders: ["찾은이 sk-SECRET"], project: null, expertName: () => null, readiness: [], scrub });
    expect(message).toContain(`제목 ${LABEL} (${URL_})`);
    expect(message).not.toContain("sk-SECRET");
  });
});

// ── finding 5: the grant line names everything; 읽기만 keeps only read tools ─────────────────────────

const EFFECTS = { send_message: "deny", send_email: "deny", publish: "deny", delete_outside: "deny", purchase: "deny" } as const;
const TOOLSETS = [[], ["workbench-peers"], ["workbench-peers", "workbench-find"], ["mcp:slack/conversations_add_message", "mcp:drive/files_update"], ["credential:학교메일"], ["browser:example.org"], ["workbench-remote"], ["workbench-peers", "mcp:drive/files_update", "credential:a", "browser:x.org"]];
const grants: GrantDraft[] = [];
for (const write of ["project", [], ["자료"]] as GrantDraft["files"]["write"][])
  for (const read of [{ read: "project" as const }, { read: "anywhere" as const }, { read: "project" as const, readPaths: ["/srv/자료"] }])
    for (const allow of [[], ["npm test"]])
      for (const fetch of ["none", "read", ["example.org"]] as GrantDraft["network"]["fetch"][])
        for (const tools of TOOLSETS)
          for (const ask of [false, true])
            grants.push({ files: { write, ...read }, commands: { allow }, network: { fetch }, tools, effects: { ...EFFECTS, ...(ask ? { send_email: "ask" as const } : {}) }, engines: ["claude"], budget: { maxConcurrent: 1, maxRunsPerDay: 12, maxSteps: 10, expiresAt: null } });

describe(`finding 5 — generated: ${grants.length} grants × 3 choices`, () => {
  it("the one line names every class the grant allows; 읽기만 leaves nothing that can write; every choice only narrows", () => {
    for (const grant of grants) {
      const line = grantLine(grant);
      const where = JSON.stringify(grant);
      // Every class, in words the person reads.
      expect(line, where).toContain(grant.files.write === "project" ? "프로젝트 폴더 안에 쓰기" : grant.files.write.length ? `정한 폴더 ${grant.files.write.length}곳에 쓰기` : "파일 쓰기 없음");
      if (grant.files.read === "anywhere") expect(line, where).toContain("어디서나 파일 읽기");
      if (grant.files.readPaths?.length) expect(line, where).toContain("프로젝트 밖 1곳 읽기(/srv/자료)");
      expect(line, where).toContain(grant.commands.allow.length ? "묻지 않는 명령 1개(npm test)" : "명령 실행 없음");
      expect(line, where).toContain(grant.network.fetch === "none" ? "인터넷 없음" : grant.network.fetch === "read" ? "인터넷 읽기" : "정한 주소 1곳 읽기(example.org)");
      const classes = toolClasses(grant);
      if (classes.read.length) expect(line, where).toContain("읽기 도구: ");
      if (classes.credentials.length) expect(line, where).toContain(`비밀 보관함 항목 ${classes.credentials.length}개`);
      if (classes.outside.length) expect(line, where).toContain(`바깥에 쓸 수 있는 도구 ${classes.outside.length}개`);
      for (const tool of grant.tools) if (!READ_TOOLS.has(tool)) expect(line, where).toContain(tool.startsWith("credential:") ? tool.slice(11) : tool.replace(/^mcp:/, "").replace(/^browser:/, ""));
      // 0.5.8 53b (C4): the grant's "ask" for an outside effect now reads what is true — the member drafts, the person sends.
      expect(line, where).toContain(grant.effects.send_email === "ask" ? "바깥으로 보내는 일: 팀원은 초안만 올리고, 보내는 것은 사람(메일 보내기)" : "바깥으로 보내기 없음");
      expect(Boolean(outsideLine(grant)), where).toBe(classes.credentials.length + classes.outside.length > 0);
      for (const choice of Object.keys(NARROW_LABEL) as NarrowChoice[]) {
        const next = narrowGrant(grant, choice);
        expect(narrowChoices(grant).includes(choice), `${choice} ${where}`).toBe(JSON.stringify(next) !== JSON.stringify(grant));
        expect(next.tools.every((tool) => grant.tools.includes(tool))).toBe(true);
        expect(next.commands.allow.every((entry) => grant.commands.allow.includes(entry))).toBe(true);
        if (choice === "read_only") {
          expect(next.tools.every((tool) => READ_TOOLS.has(tool)), where).toBe(true);
          expect(next.tools).toEqual(grant.tools.filter((tool) => READ_TOOLS.has(tool)));
          expect([next.files.write, next.commands.allow, Object.values(next.effects).includes("ask")]).toEqual([[], [], false]);
          expect(outsideLine(next)).toBeNull();
          expect(grantLine(next)).not.toMatch(/바깥에 쓸 수 있는 도구|비밀 보관함 항목/);
        }
      }
    }
  });

  it("P2.c replayed: the message shows the two MCP tools and warns before approval; 읽기만 keeps only workbench-peers and says what is left", async () => {
    const kit = await offerKit();
    await pairOn(kit, kit.telegram);
    const { entry } = expertWithCase(kit);
    await settleOffers(kit);
    const { proposal, session } = await kit.offers.propose(entry.id, { into: "new" });
    const draft = readyDraft();
    (draft.grant as Record<string, unknown>).tools = ["workbench-peers", "mcp:slack/conversations_add_message", "mcp:drive/files_update"];
    await creatorProposes(kit, session!.id, draft);
    const first = kit.telegram.sent.filter((sent) => sent.out.text.startsWith("이런 프로젝트를 만들까요?")).at(-1)!.out.text;
    expect(first).toContain("바깥에 쓸 수 있는 도구 2개(MCP slack/conversations_add_message, MCP drive/files_update)");
    expect(first).toContain("주의: 이 허락 범위로는 프로젝트 밖에 쓰거나 보낼 수 있는 도구 · 항목 2개를 묻지 않고 씁니다.");
    await pressOn(kit, kit.telegram, OFFER_LABEL.narrow);
    await pressOn(kit, kit.telegram, "읽기만");
    const after = kit.store.bots.current(proposal.id)!.revision.grant;
    expect(after.tools).toEqual(["workbench-peers"]);
    const second = kit.telegram.sent.filter((sent) => sent.out.text.startsWith("이런 프로젝트를 만들까요?")).at(-1)!.out.text;
    expect(second).toContain("허락 범위: 파일 쓰기 없음 · 명령 실행 없음 · 인터넷 읽기 · 읽기 도구: 같은 프로젝트 대화 읽기 · 바깥으로 보내기 없음");
    expect(second).not.toContain("주의:");
    // 명령 실행 없이 leaves the MCP tools: the chat is told so in words.
    const kit2 = await offerKit();
    await pairOn(kit2, kit2.telegram);
    const filed = expertWithCase(kit2);
    await settleOffers(kit2);
    const started2 = await kit2.offers.propose(filed.entry.id, { into: "new" });
    await creatorProposes(kit2, started2.session!.id, draft);
    await pressOn(kit2, kit2.telegram, OFFER_LABEL.narrow);
    await pressOn(kit2, kit2.telegram, "명령 실행 없이");
    expect(kit2.telegram.texts().some((text) => text.startsWith("명령 실행 없이(판 2) 뒤에도 남은 것: 주의:"))).toBe(true);
  });
});

// ── finding 9: no member reviews its own work ─────────────────────────────────────────────────────

describe("finding 9 — generated: the role of the work step × the role of the review / verify step after it", () => {
  const roles = ["자료 점검", "검토"];
  for (const workRole of roles) for (const checkRole of roles) for (const kind of ["review", "verify"] as const) {
    it(`work by 「${workRole}」, ${kind} by 「${checkRole}」 → ${workRole === checkRole ? "refused" : "accepted"}`, () => {
      const read = readDraft(draftJson({ openQuestions: [], steps: [
        { seq: 1, role: workRole, kind: "work", instruction: "대조표를 만듭니다", handsOver: [] },
        { seq: 2, role: checkRole, kind, instruction: "대조표를 봅니다", handsOver: [] },
      ] }), { workId: null, scrub: (text) => text });
      expect(read.ok).toBe(workRole !== checkRole);
      if (!read.ok) expect(read.errors).toContain(`steps[1].role: ${kind === "review" ? "검토" : "확인"} 단계는 그 일을 한 역할과 다른 역할이 맡아야 합니다: 2번 단계의 역할 「${workRole}」이 1번 작업 단계를 했습니다.`);
    });
  }
  it("the nearest earlier work step counts (a later work step by another role makes a review by the first role fine)", () => {
    const read = readDraft(draftJson({ openQuestions: [], steps: [
      { seq: 1, role: "자료 점검", kind: "work", instruction: "a", handsOver: [] },
      { seq: 2, role: "검토", kind: "work", instruction: "b", handsOver: [] },
      { seq: 3, role: "자료 점검", kind: "review", instruction: "c", handsOver: [] },
    ] }), { workId: null, scrub: (text) => text });
    expect(read.ok).toBe(true);
  });
});

// ── the reviewer's open question: a lent conversation after its team is disbanded ─────────────────

describe("a lent expert's conversation after its team is disbanded and its grant revoked", () => {
  it("falls back to an ordinary conversation of the person: no automated request, cards (not allows), no unattended allow; the expert's files stay protected; never 전체 접근", async () => {
    const kit = await offerKit();
    await pairOn(kit, kit.telegram);
    const { expert, entry } = expertWithCase(kit);
    await settleOffers(kit);
    const fixed = () => ({ home: join(kit.dir, "home"), gatewayPorts: [], needles: [], roots: kit.experts.protectedRoots().map((root) => ({ path: root.path, access: "write" as const, rule: "deny:expert", reason: root.reason })) });
    const broker = new GrantBroker({ store: kit.store.grants, view: (id) => kit.manager.grantView(id), fixed, scrub: (text) => text, notice: () => undefined, workExists: (id) => kit.manager.view.works.has(id), home: join(kit.dir, "home") });
    kit.bots.provisions.hooks.createGrant = (draft, subject, workId, hash) => {
      const id = broker.createGrant(draft, subject, workId, hash);
      for (const member of kit.bots.provisions.teams().find((team) => "teamId" in subject && team.id === subject.teamId)?.members ?? []) if (member.sessionId) broker.bindSession(member.sessionId, id);
      return id;
    };
    kit.bots.provisions.hooks.revokeGrant = (id) => { broker.revoke(id); };
    const { session: creator } = await kit.offers.propose(entry.id, { into: "new" });
    await creatorProposes(kit, creator!.id, { roles: (readyDraft().roles as Record<string, unknown>[]).map((role, index) => (index === 0 ? { ...role, expertId: expert.id } : role)) });
    await pressOn(kit, kit.telegram, OFFER_LABEL.make);
    await settleOffers(kit);
    const work = [...kit.manager.view.works.values()].find((one) => one.title === "HNMR 수정 요청서 준비 팀")!;
    const lent = sessionsIn(kit, work.id).find((session) => session.purpose === "자료 점검")!;
    const write = (path: string): PermissionRequest => ({ kind: "edit", targets: [path], title: "쓰기", detail: null });
    const command: PermissionRequest = { kind: "command", targets: ["npm test"], title: "명령", detail: "npm test", cwd: work.cwd };
    const memory = kit.experts.memoryPath(kit.experts.get(expert.id));
    expect(broker.governed(lent.id)).toBe(true);
    expect(broker.decideFor(lent.id, write(memory)).decision).toBe("deny");
    // Disbanded: the grant is revoked by the hook.
    const team = kit.bots.provisions.teams(work.id)[0]!;
    await kit.bots.provisions.disband(team.id);
    expect(broker.get(team.grantId!)?.state).toBe("revoked");
    expect(broker.governed(lent.id)).toBe(false);
    // An automated (team / schedule / relay) request is refused; the person may still write there.
    await expect(kit.manager.send(lent.id, "after-1", "다음 단계", [], null, null, "queue", { automated: true, actor: { kind: "team", runId: "r", stepId: "s" } })).rejects.toMatchObject({ code: "member_released" });
    // A person's request: no grant any more → the ordinary card (ask), never an allow from the old grant.
    expect(broker.decideFor(lent.id, command)).toEqual({ decision: "ask" });
    expect(broker.decideFor(lent.id, write(join(work.cwd, "a.md")))).toEqual({ decision: "ask" });
    // The engine's own guard still refuses the expert's files for a person's request (the broker only asks there).
    expect(guardDecision("Write", { file_path: memory }, work.cwd, kit.experts.sessionRoots(kit.manager.view.sessions.get(lent.id)))).not.toBeNull();
    // A turn nobody watches (unattended — the step request that was running) gets no allow without a grant either.
    const running = kit.manager.grantView(lent.id)!.requestId!;
    expect(running).toMatch(/^wf\./);
    broker.markUnattended(running);
    expect(broker.decideFor(lent.id, command).decision).not.toBe("allow");
    expect(broker.decideFor(lent.id, write(join(work.cwd, "a.md"))).decision).not.toBe("allow");
    expect(broker.decideFor(lent.id, write(memory)).decision).toBe("deny");
    // Still the expert's: its files are protected roots of the conversation; 전체 접근 refused.
    expect(kit.manager.view.sessions.get(lent.id)!.expert?.expertId).toBe(expert.id);
    expect(kit.experts.sessionRoots(kit.manager.view.sessions.get(lent.id)).map((root) => root.path)).toContain(memory);
    expect(() => kit.manager.updateSession(lent.id, { access: "full" })).toThrow();
  });
});

// ── the switch state for the screens ──────────────────────────────────────────────────────────────

describe("the snapshot carries the messenger switch", () => {
  it("offers.messenger follows the setting", async () => {
    const kit = await offerKit();
    expect(kit.manager.snapshot().offers).toEqual({ messenger: true });
    kit.offers.setSetting({ messenger: false });
    expect(kit.manager.snapshot().offers).toEqual({ messenger: false });
  });
});
