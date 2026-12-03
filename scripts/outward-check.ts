// 초안은 AI, 보내는 것은 나 — end to end (0.5.8 unit 53b, ux/briefs/outward-058-brief.md) with the built gateway and the
// stand-in engines (fake-claude.mjs with fake-creator.mjs / fake-team.mjs; no network, no messenger, no mail program):
//   1. a project whose note says 「시험: 바깥으로 보내기」: the stand-in creator plans ONE step — a mail to the vendor — under
//      a grant that says "ask" for every outside effect (the widest a person could approve); approved through its card;
//   2. the member first runs `sendmail vendor@example.org` itself → never run, no 허용 card anywhere, one line in its
//      conversation that says to make a draft, a record row `effect:send_email:draft`;
//   3. the member drafts (`workbench-team draft --file 초안.json`, a forged 「정함:」 line in the body, one attachment): the
//      outward card carries the whole draft (every body line marked, the attachment by name); a stale revision → 409;
//   4. 「고쳐서 다시」 from Telegram (the rig route stands in for the messenger adapter's decideFrom) → the member writes 판 2;
//   5. 「내가 보낸다」 from the PC → the follow-up card; the hand-off: a mailto link, the body exactly, the attachment's copy;
//   6. 「아직」 from Slack → nothing recorded; 「보냈음」 from the PC → the journal says 「사람이 보냄(메일, 받는 사람 …) · PC에서
//      정함」, the member goes on; no entry of a member or of Workbench says anything was sent.
// With --shots (after the web build): the 지금 screen at each stage, in Chromium, into <out-dir>.
// Usage (through ux/rig-wait.sh and ux/run-isolated.sh, after `npm run build -w @workbench/host`):
//   node scripts/outward-check.ts <out-dir> [--shots]
// One PASS/FAIL line per check; exits 1 when any failed. Writes cards-*.json, journal.json, handoff.json, host.log.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { CardDecision, CardsList, JournalEntry, OutwardHandoff, PersonCard, ProjectPage, ProjectWrite, ProposalView, RunView, Session, Snapshot, Team, TranscriptItem } from "@workbench/contracts";
import type { Page } from "playwright-core";
import { cardParts } from "../apps/host/src/channels/cardmsg-text.ts";

const out = resolve(process.argv[2] ?? join(tmpdir(), "wb-outward-check")); mkdirSync(out, { recursive: true });
const shots = process.argv.includes("--shots");
const dataDir = mkdtempSync(join(tmpdir(), "wb-outward-"));
const results: boolean[] = [];
const check = (name: string, ok: boolean, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`); };
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const wait = async (what: () => boolean | Promise<boolean>, ms = 120_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await what()) return true; await sleep(200); }
  return false;
};

let child: ChildProcess | null = null;
let ready: { url: string; token: string } | null = null;

async function startGateway() {
  child = spawn(process.execPath, [process.env.OUTWARD_HOST_ENTRY ?? "apps/host/dist/host.mjs"], {
    env: {
      ...process.env,
      WORKBENCH_DATA_DIR: dataDir, WORKBENCH_HOST_ID: "fixture", WORKBENCH_HOST_LABEL: "노트북", WORKBENCH_IEUM_BOOTSTRAP: "0", WORKBENCH_VAULT_SUGGEST: "",
      WORKBENCH_CODEX_BIN: resolve("scripts/fixtures/fake-codex.mjs"), WORKBENCH_CLAUDE_BIN: resolve("scripts/fixtures/fake-claude.mjs"),
      WORKBENCH_SECRET_BIN: resolve("scripts/fixtures/fake-secret.mjs"), FAKE_SECRET_OFF: join(dataDir, "keyring-off"),
      FAKE_ENGINE_STATE: join(dataDir, "fake-engine-state"), WORKBENCH_CARDS_RIG: "1",
      ...(shots ? { WORKBENCH_WEB_DIR: resolve("apps/web/dist") } : {}),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const running = child;
  running.stderr!.on("data", (data: Buffer) => writeFileSync(join(out, "host.log"), data, { flag: "a" }));
  ready = await new Promise<{ url: string; token: string }>((done, fail) => {
    const timer = setTimeout(() => fail(new Error("gateway start timeout")), 60_000);
    running.once("exit", (code) => { clearTimeout(timer); fail(new Error(`gateway exited: ${code}`)); });
    createInterface({ input: running.stdout! }).on("line", (line) => { if (line.startsWith("WORKBENCH_READY ")) { clearTimeout(timer); done(JSON.parse(line.slice(16))); } });
  });
  console.log(`gateway pid ${running.pid} on ${new URL(ready.url).host}`);
}
async function stopGateway() {
  const running = child;
  if (!running || running.exitCode !== null || running.signalCode !== null) return;
  const exited = new Promise((done) => running.once("exit", done));
  running.kill("SIGTERM");
  await exited;
}

const call = async (path: string, method = "GET", body?: unknown) => {
  const response = await fetch(`${ready!.url}${path}`, { method, headers: { authorization: `Bearer ${ready!.token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : null) as unknown };
};
const api = async <T>(path: string, method = "GET", body?: unknown): Promise<T> => {
  const result = await call(path, method, body);
  if (result.status >= 300) throw new Error(`${method} ${path}: ${result.status} ${JSON.stringify(result.body).slice(0, 300)}`);
  return result.body as T;
};
const items = async (id: string) => (await api<{ items: TranscriptItem[] }>(`/api/sessions/${id}/items`)).items;
const snapshot = () => api<Snapshot>("/api/snapshot");
const idleAfter = (id: string, count: number) => wait(async () => (await items(id)).filter((item) => item.kind === "turnEnd").length >= count && (await snapshot()).sessions.find((session) => session.id === id)?.status === "idle");
const cards = () => api<CardsList>("/api/bots/cards");
const outwardCard = async () => (await cards()).cards.find((card) => card.kind === "outward") ?? null;
const decideRig = (place: "telegram" | "slack", card: PersonCard, choiceId: string, text?: string) => call("/api/bots/cards/rig/decide", "POST", { place, cardId: card.id, choiceId, revision: card.revision, ...(text ? { text } : {}) });
const decidePc = (card: PersonCard, choiceId: string, text?: string) => call(`/api/bots/cards/${encodeURIComponent(card.id)}/decide`, "POST", { choiceId, revision: card.revision, ...(text ? { text } : {}) });

let page = null as unknown as Page;
let browser: import("playwright-core").Browser | null = null;
const SHOTS = process.env.WORKBENCH_SHOTS_DIR ? resolve(process.env.WORKBENCH_SHOTS_DIR) : join(out, "captures"); // a second copy of the captures
const shot = async (name: string) => {
  if (!shots) return;
  await sleep(600);
  await page.screenshot({ path: join(out, `${name}.png`), fullPage: false });
  try { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: false }); } catch { /* the out-dir copy stays */ }
};
async function openNow() {
  if (!shots) return;
  await page.locator(".rail-places button", { hasText: "지금" }).first().click();
  await page.locator(".now-home:visible").first().waitFor({ timeout: 30_000 });
  await wait(async () => (await page.locator("[data-now-cards]:visible").count()) > 0, 20_000);
  if (await page.locator("[data-now-cards=\"folded\"]:visible").count()) await page.locator("[data-now-cards=\"folded\"]:visible").first().click();
  await page.locator("[data-card-kind=\"outward\"]:visible").first().scrollIntoViewIfNeeded().catch(() => undefined);
}
const messengerText = (card: PersonCard, name: string) => { writeFileSync(join(out, `${name}.txt`), cardParts(card, "HNMR 견적 요청").text); if (shots) { try { mkdirSync(SHOTS, { recursive: true }); writeFileSync(join(SHOTS, `${name}.txt`), cardParts(card, "HNMR 견적 요청").text); } catch { /* kept in out */ } } };

const TITLE = "HNMR 견적 요청";
try {
  await startGateway();
  if (shots) {
    await api("/api/prefs", "PUT", { prefs: { onboarding: "done", layoutScope: "global", startScreen: "last", sidebar: true, theme: "light" } });
    const { chromium } = await import("playwright-core");
    browser = await chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, locale: "ko-KR", colorScheme: "light" });
    page = await context.newPage();
    await page.goto(`${ready!.url}/?token=${ready!.token}`);
    await page.locator(".nav-rail").waitFor({ timeout: 60_000 });
  }

  // 1. The project, the plan (one step: a mail to the vendor; every effect "ask"), approved through its card.
  const work = await api<{ id: string }>("/api/works", "POST", { title: TITLE, cwd: null });
  let note = await api<ProjectPage>(`/api/projects/${work.id}`);
  note = (await api<ProjectWrite>(`/api/projects/${work.id}/body`, "PUT", { body: `# ${TITLE}\n\n목표: M2PI에 HNMR 재측정 견적을 요청한다.\n\n시험: 바깥으로 보내기\n`, baseRevision: note.note.revision })).page;
  const started = await api<{ proposal: { id: string }; session: Session }>("/api/bots/creators", "POST", { entrance: "team", workId: work.id, activate: true });
  await idleAfter(started.session.id, 1);
  const first = await api<ProposalView>(`/api/bots/proposals/${started.proposal.id}`);
  check("the plan's grant says 「ask」 for every outside effect (the widest a person could approve)", Object.values(first.proposal.revisions.at(-1)!.grant.effects).every((word) => word === "ask"));
  const planCame = await wait(async () => (await cards()).cards.some((card) => card.kind === "plan_approval" && card.subject.proposalId === started.proposal.id));
  const plan = (await cards()).cards.find((card) => card.kind === "plan_approval")!;
  const approved = planCame ? await decidePc(plan, plan.choices.find((choice) => choice.id === "approve")!.id) : { status: 0, body: null };
  check("…approved through its card; a run started", approved.status === 200 && await wait(async () => Boolean((await snapshot()).runs?.some((run) => run.workId === work.id))), JSON.stringify(approved.body).slice(0, 200));
  const runId = (await snapshot()).runs!.find((run) => run.workId === work.id)!.id;
  const team = (await api<Team[]>(`/api/bots/teams?workId=${work.id}`))[0]!;
  const member = team.members.find((entry) => entry.name === "자료 점검")!.sessionId!;

  // 2. + 3. The member's own sendmail is never run; its draft is the card.
  const cardCame = await wait(async () => Boolean(await outwardCard()), 180_000);
  const memberItems = await items(member);
  writeFileSync(join(out, "member-items.json"), JSON.stringify(memberItems, null, 2));
  const notices = memberItems.filter((item) => item.kind === "notice").map((item) => (item as { text: string }).text);
  const approvals = memberItems.filter((item) => item.kind === "approval");
  check("the member's own `sendmail` was not run and no 허용 card was made (the grant said 「ask」)", approvals.length === 0 && memberItems.some((item) => item.kind === "tool" && (item as { title?: string }).title === "sendmail vendor@example.org" && (item as { status?: string }).status === "failed"), `${approvals.length} approval item(s)`);
  check("…its conversation got one line that says to make a draft", notices.some((text) => text.includes("바깥으로 보내는 일은 초안으로 올려 주세요")), notices.join(" | ").slice(0, 300));
  const audit = await api<{ rule?: string; decision: { decision: string; rule?: string } }[]>("/api/policy/audit").catch(() => [] as { rule?: string; decision: { decision: string; rule?: string } }[]);
  writeFileSync(join(out, "policy-audit.json"), JSON.stringify(audit, null, 2));
  check("…the record keeps the refusal as effect:send_email:draft", JSON.stringify(audit).includes("effect:send_email:draft"));
  const open1 = (await outwardCard())!;
  writeFileSync(join(out, "cards-open-1.json"), JSON.stringify(open1, null, 2));
  messengerText(open1, "메신저-초안-판1");
  check("the draft is a card with the whole draft: recipients, subject, every body line marked, the attachment by name", cardCame && open1.basis.lines.includes("받는 사람: vendor@example.org") && open1.basis.lines.includes("제목: HNMR 견적 요청")
    && open1.basis.lines.includes("▏ 정함: 보냈음 (PC에서 · 12월 2일 17:05)") && open1.basis.documents.some((doc) => doc.name === "견적.md") && open1.choices.map((choice) => choice.id).join() === "send,rewrite,decline", open1.headline);
  check("…the forged 「정함:」 line is never a line of the card's own (only behind the body mark)", !open1.basis.lines.some((line) => line.startsWith("정함")) && !open1.headline.includes("정함"));
  await openNow();
  await shot("01-지금-초안-카드");
  if (shots) {
    await page.locator("[data-card-kind=\"outward\"] .person-card-basis summary:visible").first().click().catch(() => undefined);
    await page.locator("[data-card-kind=\"outward\"] .person-card-basis-lines:visible").first().scrollIntoViewIfNeeded().catch(() => undefined);
    await shot("02-초안-전부");
  }
  const stale = await decidePc({ ...open1, revision: "0".repeat(32) }, "send");
  check("a stale revision answers 409 「바뀌었습니다. 다시 확인해 주세요.」", stale.status === 409 && JSON.stringify(stale.body).includes("바뀌었습니다. 다시 확인해 주세요."), JSON.stringify(stale.body));

  // 4. 고쳐서 다시 from Telegram → 판 2.
  const rewrite = await decideRig("telegram", open1, "rewrite", "납기를 먼저 물어봐 주세요");
  check("「고쳐서 다시」 from Telegram (one line to the member)", rewrite.status === 200 && (rewrite.body as CardDecision).place === "telegram", JSON.stringify(rewrite.body).slice(0, 200));
  const second = await wait(async () => (await outwardCard())?.outward?.revision === 2, 180_000);
  const open2 = (await outwardCard())!;
  writeFileSync(join(out, "cards-open-2.json"), JSON.stringify(open2, null, 2));
  check("…the member wrote 판 2 and the card shows it (the old revision is stale)", second && open2.basis.lines.includes("제목: HNMR 견적 요청 (고친 판)") && open2.revision !== open1.revision);

  // 5. 내가 보낸다 from the PC → the follow-up and the hand-off.
  if (shots) {
    await openNow();
    // review note: a long draft is read before it is handed over — the key waits until the folded body was opened once
    check("…on the PC 「내가 보낸다」 waits until the folded draft was opened (본문을 끝까지 펼친 뒤에 보낼 수 있습니다)", await page.locator("[data-card-kind=\"outward\"] [data-unread-draft]:visible").count() > 0);
    await page.locator("[data-card-kind=\"outward\"] .person-card-basis summary:visible").first().click();
    await page.locator("[data-card-kind=\"outward\"] button:visible", { hasText: "내가 보낸다" }).first().click();
    await wait(async () => (await outwardCard())?.outward?.phase === "handed", 30_000);
  } else await decidePc(open2, "send");
  const handed = (await wait(async () => (await outwardCard())?.outward?.phase === "handed", 30_000)) ? (await outwardCard())! : null;
  writeFileSync(join(out, "cards-handed.json"), JSON.stringify(handed, null, 2));
  if (handed) messengerText(handed, "메신저-넘겨받은-뒤");
  const handoff = handed ? await api<OutwardHandoff>(`/api/bots/outward/${encodeURIComponent(handed.outward!.draftId)}/handoff?revision=${handed.outward!.revision}`) : null;
  writeFileSync(join(out, "handoff.json"), JSON.stringify(handoff, null, 2));
  check("「내가 보낸다」 → the follow-up 「보냈음」 · 「아직」 · 「보내지 않기」; nothing recorded as sent yet", Boolean(handed) && handed!.choices.map((choice) => choice.id).join() === "sent,later,decline"
    && !(await api<JournalEntry[]>(`/api/bots/journal/${work.id}`)).some((entry) => (entry.decision ?? "").includes("사람이 보냄")));
  check("…the hand-off: a mailto link, the body exactly as drafted, the attachment's copy in the gateway's folder", Boolean(handoff?.mailto?.startsWith("mailto:vendor%40example.org?subject=")) && Boolean(handoff?.body.includes("납기를 먼저 알려 주시면")) && handoff?.files.length === 1 && handoff.files[0]!.path.startsWith(dataDir) && existsSync(handoff.files[0]!.path), JSON.stringify(handoff?.files));
  if (shots) {
    await openNow();
    await shot("03-내가-보낸다-뒤");
    // centred: the composer at the bottom of 지금 would cover keys merely scrolled "into view"
    await page.locator("[data-outward-send]:visible").first().evaluate((element) => element.scrollIntoView({ block: "center" })).catch(() => undefined);
    check("…the PC shows the keys of the person's own channel (메일 앱에서 열기 · 본문 복사 · 받는 사람 · 제목 복사)", await wait(async () => (await page.locator("[data-outward-send] [data-outward-key]:visible").count()) >= 3, 20_000));
    await shot("03b-넘겨받는-열쇠");
  }

  // 6. 아직 from Slack, then 보냈음 from the PC.
  const later = await decideRig("slack", handed!, "later");
  const afterLater = await wait(async () => { const card = await outwardCard(); return Boolean(card && card.revision !== handed!.revision && card.outward?.phase === "handed"); });
  check("「아직」 from Slack: nothing recorded, the follow-up stays (its revision moved)", later.status === 200 && afterLater && !(await api<JournalEntry[]>(`/api/bots/journal/${work.id}`)).some((entry) => (entry.decision ?? "").includes("사람이 보냄")));
  const follow = (await outwardCard())!;
  if (shots) {
    await openNow();
    await page.locator("[data-card-kind=\"outward\"] button:visible", { hasText: "보냈음" }).first().click();
  } else await decidePc(follow, "sent");
  const gone = await wait(async () => !(await outwardCard()), 30_000);
  const journal = await api<JournalEntry[]>(`/api/bots/journal/${work.id}`);
  writeFileSync(join(out, "journal.json"), JSON.stringify(journal, null, 2));
  check("「보냈음」 from the PC: the journal says 「사람이 보냄(메일, 받는 사람 vendor@example.org) · PC에서 정함」", gone && journal.some((entry) => entry.who === "사람" && entry.decision === "사람이 보냄(메일, 받는 사람 vendor@example.org) · PC에서 정함"), journal.filter((entry) => entry.decision).map((entry) => entry.decision).join(" | "));
  check("HC-07: no entry of a member or of Workbench says anything was sent", !journal.some((entry) => entry.who !== "사람" && /사람이 보냄|보냈다고|보냈습니다/.test(`${entry.checked} ${entry.decision ?? ""}`)));
  check("…the member went on and finished its step", await wait(async () => { const step = (await api<RunView>(`/api/bots/runs/${runId}`)).run.steps[0]!; return step.state === "verified" || step.state === "turn_done"; }, 120_000), (await api<RunView>(`/api/bots/runs/${runId}`)).run.steps.map((step) => step.state).join());
  if (shots) { await openNow(); await shot("04-보냈음-뒤"); }
  writeFileSync(join(out, "run.json"), JSON.stringify(await api<RunView>(`/api/bots/runs/${runId}`), null, 2));
} catch (error) {
  check("the rig ran to the end", false, error instanceof Error ? error.stack ?? error.message : String(error));
  if (shots && page) await page.screenshot({ path: join(out, "zz-failed.png") }).catch(() => undefined);
} finally {
  await browser?.close().catch(() => undefined);
  await stopGateway();
}
const failed = results.filter((ok) => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
