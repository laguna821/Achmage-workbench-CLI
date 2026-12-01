// 0.5.7 D2 end to end with the built gateway, the stand-in Bot API and the stand-in engines (ux/briefs/offers-057-brief.md):
//   an expert's mission files a case → its notice reaches the paired Telegram chat (계획 세우기 / 보류) → the person (the
//   PC route) proposes it as a new project → the stand-in creator, in the expert's place, writes a plan with the expert
//   lent to the checking role and no open question → ONE message with 계획 보기 / 범위 수정 / 프로젝트 만들기 / 보류 →
//   계획 보기 answers the plan → 프로젝트 만들기 → the project, the team and the first step exist once → the message was
//   edited to 만들었습니다; the lent member's request carried the expert's memory; a second press changes nothing.
// Real parts: the built gateway (apps/host/dist) with its channel core and Telegram adapter, routes, missions, cases,
// proposals, provisioning, runs, the broker, the adapters and the engine tools. Stand-ins: the Bot API
// (apps/host/src/channels/fake-telegram.ts on 127.0.0.1), the engines (fake-claude.mjs / fake-codex.mjs with
// fake-cases.mjs, fake-creator.mjs, fake-team.mjs), the keyring (fake-secret.mjs). No browser, no network.
// Usage (through ux/run-isolated.sh, after the host build):  node scripts/offers-check.ts <out-dir>
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { Case, ChannelsState, ExpertView, Mission, OfferMessage, ProjectProposal, ProposalView, Session, Snapshot, Team, TranscriptItem, WorkflowRun } from "@workbench/contracts";
import { FAKE_TOKEN, FakeTelegram } from "../apps/host/src/channels/fake-telegram.ts";
import { gatewayLaunch } from "./fixtures/launch-gateway.ts";

const out = resolve(process.argv[2] ?? join(tmpdir(), "wb-offers-check")); mkdirSync(out, { recursive: true });
const temp = mkdtempSync(join(tmpdir(), "wb-offers-check-"));
const dataDir = join(temp, "data");
mkdirSync(dataDir, { recursive: true });
const results: boolean[] = [];
const check = (name: string, ok: boolean, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`); };
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const wait = async (what: () => boolean | Promise<boolean>, ms = 90_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await what()) return true; } catch { /* not yet */ } await sleep(150); }
  return false;
};

const fake = new FakeTelegram();
await fake.start();
let child: ChildProcess | null = null;
let ready: { url: string; token: string } | null = null;
const api = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
  const response = await fetch(`${ready!.url}${path}`, { method, headers: { authorization: `Bearer ${ready!.token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text.slice(0, 300)}`);
  return (text ? JSON.parse(text) : null) as T;
};
const snapshot = () => api<Snapshot>("GET", "/api/snapshot");
const items = async (id: string) => (await api<{ items: TranscriptItem[] }>("GET", `/api/sessions/${id}/items`)).items;
const texts = () => fake.texts();
const sentWith = (prefix: string) => fake.of("sendMessage").filter((call) => String(call.params.text).startsWith(prefix));
const labelsOf = (call: { params: Record<string, unknown> }) => ((call.params.reply_markup as { inline_keyboard?: { text: string }[][] } | undefined)?.inline_keyboard ?? []).flat().map((button) => button.text);

try {
  const started = gatewayLaunch(process.env.OFFERS_HOST_ENTRY ?? "apps/host/dist/host.mjs", resolve("scripts/fixtures/fake-secret.mjs"));
  process.on("exit", started.cleanup);
  child = spawn(started.command, started.args, {
    env: {
      ...process.env,
      WORKBENCH_DATA_DIR: dataDir, WORKBENCH_HOST_ID: "fixture", WORKBENCH_HOST_LABEL: "노트북", WORKBENCH_IEUM_BOOTSTRAP: "0", WORKBENCH_VAULT_SUGGEST: "",
      WORKBENCH_WEB_DIR: resolve("apps/web/dist"),
      WORKBENCH_CODEX_BIN: resolve("scripts/fixtures/fake-codex.mjs"), WORKBENCH_CLAUDE_BIN: resolve("scripts/fixtures/fake-claude.mjs"),
      WORKBENCH_AGY_BIN: resolve("scripts/fixtures/fake-agy.mjs"), FAKE_AGY_STATE: join(temp, "agy-state"),
      WORKBENCH_TELEGRAM_API: fake.url, WORKBENCH_SECRET_BIN: resolve("scripts/fixtures/fake-secret.mjs"),
      FAKE_SECRET_OFF: join(dataDir, "keyring-off"), FAKE_ENGINE_STATE: join(temp, "fake-engine-state"), ...started.env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stderr!.on("data", (data: Buffer) => writeFileSync(join(out, "host.log"), data, { flag: "a" }));
  ready = await new Promise<{ url: string; token: string }>((done, fail) => {
    const timer = setTimeout(() => fail(new Error("gateway start timeout")), 60_000);
    child!.once("exit", (code) => { clearTimeout(timer); fail(new Error(`gateway exited: ${code}`)); });
    createInterface({ input: child!.stdout! }).on("line", (line) => { if (line.startsWith("WORKBENCH_READY ")) { clearTimeout(timer); done(JSON.parse(line.slice(16))); } });
  });
  console.log(`gateway pid ${child.pid}`);

  // 0. The phone, paired as the PC screen pairs it.
  await api("POST", "/api/channels/telegram/bots", { token: FAKE_TOKEN });
  const link = await api<{ link: string }>("POST", `/api/channels/telegram/bots/${fake.botId}/pairing`, {});
  fake.message(`/start ${new URL(link.link).searchParams.get("start")}`);
  await wait(async () => Boolean((await api<ChannelsState>("GET", "/api/channels")).bots[0]?.pairing.request));
  const request = (await api<ChannelsState>("GET", "/api/channels")).bots[0]!.pairing.request!;
  await api("POST", `/api/channels/telegram/bots/${fake.botId}/pairing/${request.id}`, { approve: true });
  check("the phone is paired", await wait(() => texts().some((text) => text.startsWith("연결되었습니다"))));
  check("the setting 「전문가의 제안을 메신저로 받기」 is on by default", (await api<{ messenger: boolean }>("GET", "/api/bots/offers/settings")).messenger === true);

  // 1. An expert's mission finds a reply in its watched folder and files a case.
  const watched = join(temp, "mail-folder");
  mkdirSync(watched, { recursive: true });
  const sheet = join(watched, "회신-3차.md");
  writeFileSync(sheet, "# M2PI 회신 3차\n- 3번: 수정 완료\n");
  const view = await api<ExpertView>("POST", "/api/experts", { name: "학술지 운영 담당", provider: "claude", model: null, effort: null, role: "학술지 투고 메일을 살피고 할 일을 찾습니다." });
  const expertId = view.expert.id;
  const mission = await api<Mission>("POST", `/api/experts/${expertId}/missions`, { purpose: `메일 자료를 살핍니다. [[case-file --key hnmr-3차 --title 'HNMR 수정 요청 건' --summary '업체가 요청표 3번을 고쳤다고 회신했습니다' --impact high --deadline 2026-12-20 --source ${sheet}]]`, sources: [{ kind: "folder", path: watched }], precheck: "none", notifyWhen: { minImpact: "medium", note: "" } });
  await api("POST", `/api/experts/${expertId}/missions/${mission.id}/run`);
  check("the mission's run filed a case", await wait(async () => (await api<{ cases: Case[] }>("GET", "/api/bots/cases")).cases.length === 1));
  const filed = (await api<{ cases: Case[] }>("GET", "/api/bots/cases")).cases[0]!;
  check("…its notice reached the chat with 계획 세우기 / 보류", await wait(() => sentWith("전문가 「학술지 운영 담당」이 일을 찾았습니다").length === 1), texts().slice(-2).join(" | "));
  const notice = sentWith("전문가 「학술지 운영 담당」이 일을 찾았습니다")[0]!;
  check("…its buttons", labelsOf(notice).join() === "계획 세우기,보류", labelsOf(notice).join());

  // 2. The person (PC route) proposes it as a new project; the same again is the same proposal.
  const proposed = await api<{ proposal: ProjectProposal; session: Session; sent: boolean; again: boolean }>("POST", `/api/bots/cases/${filed.id}/propose`, { into: "new" });
  check("PC: 프로젝트로 → a proposal marked with the case, its creator in the expert's place", proposed.proposal.caseId === filed.id && proposed.sent && proposed.session.workId === view.expert.homeWorkId && proposed.session.creator?.proposalId === proposed.proposal.id);
  const again = await api<{ proposal: ProjectProposal; again: boolean }>("POST", `/api/bots/cases/${filed.id}/propose`, { into: "new" });
  check("…the same case again → the same proposal", again.again && again.proposal.id === proposed.proposal.id);
  const device = await fetch(`${ready.url}/api/bots/cases/${filed.id}/propose`, { method: "POST", headers: { authorization: `Bearer ${ready.token}`, "content-type": "application/json", "x-workbench-device": "phone" }, body: "{}" });
  check("…a paired device's request is refused (PC only)", device.status === 403, String(device.status));

  // 3. The stand-in creator writes a plan with the expert lent → ONE message with four buttons.
  check("the creator wrote a plan → one proposal message", await wait(() => sentWith("이런 프로젝트를 만들까요?").length === 1, 120_000), texts().slice(-3).join(" | "));
  const message = sentWith("이런 프로젝트를 만들까요?")[0]!;
  writeFileSync(join(out, "message.txt"), String(message.params.text));
  check("…with 계획 보기 / 범위 수정 / 프로젝트 만들기 / 보류", labelsOf(message).join() === "계획 보기,범위 수정,프로젝트 만들기,보류", labelsOf(message).join());
  const text = String(message.params.text);
  check("…naming title, why now, goal, roles (the lent expert), the grant", ["「HNMR 수정 요청 건 대응」", "왜 지금: 영향 큼 · 마감 2026-12-20", "완료 목표: 사안 「HNMR 수정 요청 건」", "자료 점검(Claude · 전문가 「학술지 운영 담당」)", "허락 범위: "].every((part) => text.includes(part)), text);
  const pv = await api<ProposalView>("GET", `/api/bots/proposals/${proposed.proposal.id}`);
  check("the proposal's view says the message went (offer: sent, telegram)", pv.offer?.state === "sent" && pv.offer.where[0]?.messenger === "telegram", JSON.stringify(pv.offer));

  // 4. 계획 보기 → the plan.
  const before = texts().length;
  const viewButton = fake.button("계획 보기");
  fake.press(viewButton.data, { messageId: viewButton.messageId });
  check("계획 보기 answers the plan of that revision", await wait(() => texts().slice(before).some((entry) => entry.includes("제가 이해한 것") && entry.includes("전문가 「학술지 운영 담당」"))), texts().slice(before).join(" | ").slice(0, 300));
  writeFileSync(join(out, "plan-answer.txt"), texts().slice(before).join("\n---\n"));

  // 5. 프로젝트 만들기 → one project, one team, the first step; the message edited.
  const make = fake.button("프로젝트 만들기");
  const sentBefore = fake.of("sendMessage").length;
  fake.press(make.data, { messageId: make.messageId });
  check("…the message is edited to 만들었습니다 with the first step's state", await wait(() => /만들었습니다: 「HNMR 수정 요청 건 대응」 · 첫 단계 「자료 점검」: /.test(fake.shown(make.messageId) ?? ""), 120_000), fake.shown(make.messageId) ?? "");
  const works = (await snapshot()).works.filter((work) => work.title === "HNMR 수정 요청 건 대응");
  check("one project", works.length === 1, String(works.length));
  const work = works[0]!;
  const teams = await api<Team[]>("GET", `/api/bots/teams?workId=${work.id}`);
  check("one team, its checking member the lent expert", teams.length === 1 && teams[0]!.members.find((member) => member.name === "자료 점검")?.expertId === expertId);
  const runs = await api<WorkflowRun[]>("GET", `/api/bots/runs?workId=${work.id}`);
  check("one run", runs.length === 1, String(runs.length));
  const members = (await snapshot()).sessions.filter((session) => session.workId === work.id && session.teamMember);
  const lent = members.find((session) => session.purpose === "자료 점검");
  check("the lent member's conversation is in the project and is the expert's", Boolean(lent && lent.expert?.expertId === expertId && lent.workId === work.id));
  const firstRequests = async () => { let count = 0; for (const member of members) count += (await items(member.id)).filter((item) => item.kind === "user" && /^user:wf\.[^.]+\.[^.]+\.1$/.test(item.id)).length; return count; };
  check("one first request", await wait(async () => (await firstRequests()) === 1), String(await firstRequests()));
  check("…and the lent member's request carried the expert's memory block (stand-in echo)", await wait(async () => (await items(lent!.id)).some((item) => item.kind === "assistant" && item.text.includes("받은 전문가 기억: 있음")), 60_000));
  check("nothing was asked on the phone after the press (AC-14)", fake.of("sendMessage").slice(sentBefore).length === 0, fake.of("sendMessage").slice(sentBefore).map((call) => String(call.params.text)).join(" | "));
  check("the case is accepted with its proposal", (await api<{ case: Case }>("GET", `/api/bots/cases/${filed.id}`)).case.proposalId === proposed.proposal.id);

  // 6. A second press of the same button changes nothing (AC-01 through the messenger path).
  fake.press(make.data, { messageId: make.messageId });
  await sleep(1_500);
  check("a second press: still one project, one team", (await snapshot()).works.filter((entry) => entry.title === "HNMR 수정 요청 건 대응").length === 1 && (await api<Team[]>("GET", `/api/bots/teams?workId=${work.id}`)).length === 1);
  const offers = await api<OfferMessage[]>("GET", `/api/bots/offers?proposalId=${proposed.proposal.id}`);
  writeFileSync(join(out, "offers.json"), JSON.stringify(offers, null, 2));
  check("the message's record: approved in the messenger", offers.some((row) => row.state === "approved" && row.approvedVia === "messenger"), JSON.stringify(offers.map((row) => row.state)));
  writeFileSync(join(out, "telegram-calls.json"), JSON.stringify(fake.calls.filter((call) => call.method !== "getUpdates"), null, 2));
} catch (error) {
  check("the rig ran to the end", false, error instanceof Error ? error.stack ?? error.message : String(error));
} finally {
  if (child && child.exitCode === null) {
    child.kill("SIGTERM");
    await new Promise((done) => child!.once("exit", done));
    console.log(`gateway ${child.pid} stopped`);
  }
  await fake.stop();
}
const failed = results.filter((ok) => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
