import { afterEach, describe, expect, it } from "vitest";
import { CHAIN_LIMIT_LINE } from "../provider-policy.ts";
import { PREAMBLE_VERSION } from "../channels/preamble.ts";
import { REMOTE_USAGE } from "../channels/remote.ts";
import { cleanKits, pair, say, sessionOf, settle, startKit, userItems, type Kit } from "../channels/test-kit.ts";
import { ExpertService } from "./experts.ts";
import { GrantBroker } from "./grant-broker.ts";
import { MissionService } from "./missions.ts";

// Being asked from the phone (0.5.7 C3): the messenger remote lists the experts (`experts`) and hands a request to one's
// desk conversation by name (`ask --expert <이름>`): the chat's own origin (the answer comes back to the chat the
// remote's way), actor `relay`, the remote's per-turn bound and the chain limit (AC-11).

afterEach(() => cleanKits());

type Answer = { ok: boolean; error?: string; message?: string; [key: string]: unknown };
const json = (answer: { stdout: string }) => JSON.parse(answer.stdout) as Answer;
const pointer = (kit: Kit) => sessionOf(kit, kit.core.bindings()[0]!.pointerSessionId!);
const run = (kit: Kit, sessionId: string, args: string[], input = "") => kit.core.remote(sessionId, args, input);

async function setup() {
  const kit = await startKit();
  const experts = new ExpertService({ manager: kit.manager, store: kit.store.experts, dataDir: kit.dataDir, bus: kit.bus });
  experts.attach();
  const grants = new GrantBroker({ store: kit.store.grants, view: (id) => kit.manager.grantView(id), fixed: () => ({ roots: [], home: kit.dir, gatewayPorts: [], needles: [] }), scrub: (text) => text, notice: () => undefined });
  const missions = new MissionService({ manager: kit.manager, store: kit.store.missions, experts, grants, bus: kit.bus });
  missions.attach();
  const mft = experts.create({ name: "MFT 연구 전문가", provider: "claude", model: null, effort: null, role: "" }).expert;
  missions.create(mft.id, { purpose: "새 논문을 기존 노트와 비교해 읽을 것을 제안" });
  const old = experts.create({ name: "옛 조교", provider: "claude", model: null, effort: null, role: "" }).expert;
  experts.retire(old.id, old.revision);
  await pair(kit);
  await say(kit, "MFT 연구 전문가에게 이번 주 새 논문 있는지 물어봐");
  const remote = pointer(kit);
  return { kit, experts, missions, mft, remote };
}

describe("the remote's experts", () => {
  it("experts lists the experts (not the retired) with what each looks after and its state", async () => {
    const { kit, remote, experts, mft } = await setup();
    const answer = json(await run(kit, remote.id, ["experts"]));
    expect(answer).toEqual({ ok: true, experts: [{ name: "MFT 연구 전문가", state: "일하는 중", looksAfter: ["새 논문을 기존 노트와 비교해 읽을 것을 제안"] }] });
    experts.pause(mft.id, experts.get(mft.id).revision);
    expect(json(await run(kit, remote.id, ["experts"])).experts).toEqual([{ name: "MFT 연구 전문가", state: "잠시 멈춤", looksAfter: ["새 논문을 기존 노트와 비교해 읽을 것을 제안"] }]);
    expect(REMOTE_USAGE).toContain("workbench-remote ask --expert <이름>");
  });

  it("ask --expert hands the instruction to the expert's desk as the chat's request; the answer comes back to the chat", async () => {
    const { kit, remote, experts, mft } = await setup();
    const answer = json(await run(kit, remote.id, ["ask", "--expert", "MFT 연구 전문가"], "이번 주 새 논문 있는지 봐 줘"));
    expect(answer).toMatchObject({ ok: true, expert: "MFT 연구 전문가", project: "MFT 연구 전문가" });
    const desk = experts.get(mft.id).deskSessionId!;
    expect(answer.conversation).toBe(desk);
    const item = userItems(kit, desk)[0]!;
    expect(item.text).toBe("이번 주 새 논문 있는지 봐 줘");
    expect(item.origin).toMatchObject({ channel: "telegram", bindingId: kit.core.bindings()[0]!.id, context: PREAMBLE_VERSION });
    expect(item.actor).toEqual({ kind: "relay", fromSessionId: remote.id });
    expect(item.chain).toMatchObject({ depth: 1 });
    // The chat stays at the remote; the hand-over line names the expert's place.
    expect(pointer(kit).id).toBe(remote.id);
    expect(kit.adapter.texts().find((text) => text.includes("맡겼습니다"))).toContain("「MFT 연구 전문가」");
    kit.engine.finish(remote.id);
    await settle(kit);
    kit.engine.say(desk, "이번 주에는 Haidt 2024 하나가 새로 나왔습니다.");
    kit.engine.finish(desk);
    await settle(kit);
    expect(kit.adapter.sent.filter((entry) => entry.out.text.includes("Haidt 2024 하나가"))).toHaveLength(1);
  });

  it("an unknown or retired name answers the list; a paused expert can still be asked", async () => {
    const { kit, remote, experts, mft } = await setup();
    const unknown = json(await run(kit, remote.id, ["ask", "--expert", "없는 사람"], "x"));
    expect(unknown).toMatchObject({ ok: false, error: "no_expert" });
    expect(unknown.message).toContain("있는 전문가: MFT 연구 전문가");
    expect(json(await run(kit, remote.id, ["ask", "--expert", "옛 조교"], "x"))).toMatchObject({ ok: false, error: "expert_retired" });
    expect(json(await run(kit, remote.id, ["ask"], "x"))).toMatchObject({ ok: false, error: "usage" });
    // The desk is reached only by ask: tell to it is refused as before.
    experts.pause(mft.id, experts.get(mft.id).revision);
    const asked = json(await run(kit, remote.id, ["ask", "--expert", "mft 연구 전문가"], "멈춘 동안에도 물어볼게"));
    expect(asked).toMatchObject({ ok: true });
    expect(json(await run(kit, remote.id, ["tell", "--conversation", asked.conversation as string], "x"))).toMatchObject({ ok: false, error: "expert_place" });
  });

  it("ask counts toward the five hand-overs of a turn", async () => {
    const { kit, remote } = await setup();
    for (let index = 0; index < 5; index += 1) expect(json(await run(kit, remote.id, ["ask", "--expert", "MFT 연구 전문가"], `질문 ${index}`)).ok).toBe(true);
    expect(json(await run(kit, remote.id, ["ask", "--expert", "MFT 연구 전문가"], "여섯째"))).toMatchObject({ ok: false, error: "too_many" });
  });

  it("AC-11: a remote turn already four hand-overs deep hands no further", async () => {
    const { kit, remote } = await setup();
    kit.engine.finish(remote.id);
    await settle(kit);
    const binding = kit.core.bindings()[0]!;
    await kit.manager.send(remote.id, `ch:telegram:${binding.botId}:deep`, "깊은 요청", [], null, null, "auto", {
      origin: { channel: "telegram", bindingId: binding.id, context: PREAMBLE_VERSION }, activate: false,
      actor: { kind: "relay", fromSessionId: "elsewhere" }, chain: { rootId: "root-1", depth: 4 },
    });
    const answer = json(await run(kit, remote.id, ["ask", "--expert", "MFT 연구 전문가"], "더 넘겨"));
    expect(answer).toMatchObject({ ok: false, error: "chain_limit", message: CHAIN_LIMIT_LINE });
  });
});
