import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { attachAsk, type AskWire } from "./ask-wire.ts";
import { expertWithCase } from "./offer-kit.ts";
import { cleanTalkKits, expertWithDesk, settleTalk, talkKit, userItems, type TalkKit } from "./talk-kit.ts";

// 0.5.8 54b: an ask through the REAL session manager and grant broker (the talk unit's kit: stand-in engines, the
// injected clock). The ask's request reaches the engine with the expert's role note and memory, then the answering
// instructions and the record; it runs under the read-only grant and is unattended — so a write, an outward effect and
// a team / project start are refused, never a card the person must answer.

const wires: AskWire[] = [];
afterEach(async () => { for (const wire of wires.splice(0)) wire.close(); await cleanTalkKits(); });

function withAsk(kit: TalkKit) {
  const wire = attachAsk({ bots: kit.bots, store: kit.store, manager: kit.manager, experts: kit.experts, grants: kit.grants, bus: kit.bus, scrub: (text) => text.replaceAll("sk-SECRET", "[숨김]"), dataDir: kit.dataDir,
    talk: kit.wire.talk, cases: kit.cases, vault: { root: () => kit.vault, hidden: () => false }, channel: null, tickMs: 3_600_000, now: () => kit.clock.now });
  wires.push(wire);
  return wire;
}

describe("an ask's request, a real conversation under the read-only grant", () => {
  it("about an expert: the role note and memory, then the instructions and the record reach the engine; the request is unattended", async () => {
    const kit = await talkKit({ vault: true });
    const { expert } = expertWithDesk(kit);
    const wire = withAsk(kit);
    const ask = wire.asks.open({ kind: "expert", expertId: expert.id });
    const session = kit.manager.view.sessions.get(ask.sessionId)!;
    expect(session.workId).toBe(expert.homeWorkId);
    expect(session.expert?.expertId).toBe(expert.id);
    expect(session.expert?.talkId).toBeUndefined();
    expect(kit.grants.grantOf(ask.sessionId)).toMatchObject({ approvedRevisionHash: "read-only:v1", subject: { expertId: expert.id, missionId: "ask" } });
    expect(ask).toMatchObject({ provider: "claude", engineWhy: "expert" });
    await kit.manager.send(ask.sessionId, "ask-q1", "왜 이 역할을 맡았나요?");
    await settleTalk(kit);
    const sent = kit.claude.sent.find((entry) => entry.sessionId === ask.sessionId)!;
    expect(sent).toBeTruthy();
    const instructions = userItems(kit, ask.sessionId).at(-1)!.runSettings!.instructions;
    expect(instructions).toContain("MFT 문헌을 따라갑니다"); // the role note (the experts' run settings)
    expect(instructions).toContain("[이 일에 대해 묻기 · 답하는 지침 v1]");
    expect(instructions).toContain("「역할 노트 1판」");
    expect(instructions).not.toContain("[커피챗 · 대화 지침"); // not a talk
    expect(instructions.indexOf("MFT 문헌을 따라갑니다")).toBeLessThan(instructions.indexOf("[이 일에 대해 묻기"));
    expect(kit.store.grants.unattended("ask-q1")).toBe(true);
  });

  it("a write, an outward effect, a project / team start are refused in the ask conversation; reading is allowed", async () => {
    const kit = await talkKit({ vault: true });
    const { expert } = expertWithDesk(kit);
    const wire = withAsk(kit);
    const ask = wire.asks.open({ kind: "expert", expertId: expert.id });
    await kit.manager.send(ask.sessionId, "ask-q2", "왜?");
    await settleTalk(kit);
    const desk = join(kit.experts.folder(expert), "책상");
    const write = kit.grants.decideFor(ask.sessionId, { kind: "edit", targets: [join(desk, "a.md")], title: "Write", detail: null, tool: "Write" });
    expect(write.decision).toBe("hold"); // not run, and never "ask" (no card for the person)
    const send = kit.grants.decideFor(ask.sessionId, { kind: "other", targets: ["professor@example.org"], title: "메일 보내기", detail: null, tool: "send_email", effect: "send_email" });
    expect(send.decision).toBe("deny");
    // A command that starts or changes anything is outside the grant: held, not run.
    for (const line of ["npm run deploy", "git commit -am x", "curl -X POST https://example.org/x"]) expect(kit.grants.decideFor(ask.sessionId, { kind: "command", targets: [line], title: "Bash", detail: null, tool: "Bash" }).decision).not.toBe("allow");
    // The gateway's own tools reach no ask conversation: workbench-bot is not given to it (no plan, case, memory line or
    // topic can come from asking), and workbench-team answers only a team member's conversation.
    const session = kit.manager.view.sessions.get(ask.sessionId)!;
    expect(kit.bots.tool.spec.eligible(session)).toBe(false);
    expect(kit.bots.team.spec.eligible(session)).toBe(false);
    const read = kit.grants.decideFor(ask.sessionId, { kind: "read", targets: [join(kit.experts.folder(expert), "역할.md")], title: "Read", detail: null, tool: "Read" });
    expect(read.decision).toBe("allow");
    // Nothing was put before the person: no approval item in the conversation.
    expect(kit.manager.items(ask.sessionId).items.some((item) => item.kind === "approval")).toBe(false);
  });

  it("about a case: the conversation goes to the place of the expert who found it; its file is the material", async () => {
    const kit = await talkKit({ vault: true });
    const { expert, entry } = expertWithCase(kit);
    const wire = withAsk(kit);
    const ask = wire.asks.open({ kind: "case", caseId: entry.id });
    expect(ask).toMatchObject({ workId: expert.homeWorkId, title: entry.title, engineWhy: "expert" });
    const text = wire.asks.material(ask).text;
    for (const words of ["「사안 「HNMR 수정 요청 건」」", "「사안 근거 1」 (주 자료)", "mail-hnmr-1", "「사안 발견"]) expect(text).toContain(words);
  });
});
