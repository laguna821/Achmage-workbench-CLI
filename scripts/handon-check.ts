// 건네기 · 쓰는 사람의 보기 · 막힌 자리, end to end (0.5.8 unit 55b, ux/briefs/handon-058-brief.md), with the built gateway
// and the stand-in engines (fake-claude.mjs / fake-codex.mjs with fake-creator.mjs and fake-team.mjs; no network). TWO
// gateways with SEPARATE data folders: the giver and the receiver.
//
// --part gateway (HTTP only):
//   G1. giver: a project, 팀 꾸리기 with the stand-in creator, the plan approved (its run paused at once);
//   G2. giver: the export summary (parts with sizes, 허락 범위 named as left out, no blocked place), the file;
//       the file holds no grant, no credential-shaped string, no absolute path, none of the giver's ids or folders;
//   G3. receiver (a fresh folder): the import preview (every role note in full, the needs); nothing made by the preview;
//       「들이기」 → a proposal, NO grant on the receiver; the received file kept as received;
//   G4. receiver: approved by the receiver (the 0.5.7 route, bound to the hash) → team made, NO run yet; the user's view
//       opens first with the request line; one request line → a run of the approved plan carrying the words;
//   G5. receiver: the stand-in members do the steps to the end → a result with its facts; the gaps page (received);
//   G6. the view is not access control: the run routes answer the same in both views; a paired device is refused.
// --part screen (Chromium, the built UI): give through the export summary (download), receive through 「건네받은 묶음
//   들이기」 (preview with role notes → 들이기 → plan → 승인하고 팀 만들기), the user's view → one request line → result →
//   「안을 열어 보기」 → 막힌 자리; captures in light and dark with --shots.
// Usage (through ux/run-isolated.sh, after the web and host builds): node scripts/handon-check.ts <out-dir> [--part gateway|screen] [--shots]
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { inflateRawSync } from "node:zlib";
import type { Page } from "playwright-core";
import type { ApprovalGrant, CardDecision, CardsList, ExportPreview, GapsPage, ImportAccepted, ImportPreview, ProjectPage, ProjectWrite, ProposalApproval, ProposalView, RunResults, RunView, Session, Snapshot, Team, TranscriptItem, UserTeam } from "@workbench/contracts";

const out = resolve(process.argv[2] ?? join(tmpdir(), "wb-handon-check")); mkdirSync(out, { recursive: true });
const partAt = process.argv.indexOf("--part");
const part = partAt > 0 ? process.argv[partAt + 1] ?? "all" : "all";
const shots = process.argv.includes("--shots");
const results: boolean[] = [];
const check = (name: string, ok: boolean, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`); };
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const wait = async (what: () => boolean | Promise<boolean>, ms = 120_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await what()) return true; } catch { /* not yet */ } await sleep(250); }
  return false;
};

type Gateway = { label: string; dataDir: string; child: ChildProcess; url: string; token: string };
const gateways: Gateway[] = [];
async function startGateway(label: string): Promise<Gateway> {
  const dataDir = mkdtempSync(join(tmpdir(), `wb-handon-${label}-`));
  const token = randomBytes(18).toString("base64url");
  const child = spawn(process.execPath, [process.env.HANDON_HOST_ENTRY ?? "apps/host/dist/host.mjs"], {
    env: {
      ...process.env,
      WORKBENCH_DATA_DIR: dataDir, WORKBENCH_HOST_ID: `fixture-${label}`, WORKBENCH_HOST_LABEL: label === "giver" ? "보내는 사람의 노트북" : "받는 사람의 노트북", WORKBENCH_IEUM_BOOTSTRAP: "0", WORKBENCH_VAULT_SUGGEST: "",
      WORKBENCH_WEB_DIR: resolve("apps/web/dist"),
      WORKBENCH_CODEX_BIN: resolve("scripts/fixtures/fake-codex.mjs"), WORKBENCH_CLAUDE_BIN: resolve("scripts/fixtures/fake-claude.mjs"),
      WORKBENCH_SECRET_BIN: resolve("scripts/fixtures/fake-secret.mjs"), FAKE_SECRET_OFF: join(dataDir, "keyring-off"),
      FAKE_ENGINE_STATE: join(dataDir, "fake-engine-state"), WORKBENCH_TOKEN: token,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stderr!.on("data", (data: Buffer) => writeFileSync(join(out, `host-${label}.log`), data, { flag: "a" }));
  const ready = await new Promise<{ url: string; token: string }>((done, fail) => {
    const timer = setTimeout(() => fail(new Error(`gateway ${label} start timeout`)), 60_000);
    child.once("exit", (code) => { clearTimeout(timer); fail(new Error(`gateway ${label} exited: ${code}`)); });
    createInterface({ input: child.stdout! }).on("line", (line) => { if (line.startsWith("WORKBENCH_READY ")) { clearTimeout(timer); done(JSON.parse(line.slice(16))); } });
  });
  const gateway = { label, dataDir, child, url: ready.url, token: ready.token };
  gateways.push(gateway);
  console.log(`gateway (${label}) pid ${child.pid} on ${new URL(ready.url).host}`);
  return gateway;
}
async function stopAll() {
  for (const gateway of gateways.splice(0)) {
    if (gateway.child.exitCode !== null || gateway.child.signalCode !== null) continue;
    const exited = new Promise((done) => gateway.child.once("exit", done));
    gateway.child.kill("SIGTERM");
    await exited;
  }
}

const caller = (gateway: Gateway) => {
  const call = async (path: string, method = "GET", body?: unknown, headers: Record<string, string> = {}) => {
    const response = await fetch(`${gateway.url}${path}`, { method, headers: { authorization: `Bearer ${gateway.token}`, "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const type = response.headers.get("content-type") ?? "";
    if (type.includes("zip")) return { status: response.status, body: Buffer.from(await response.arrayBuffer()) as unknown };
    const text = await response.text();
    return { status: response.status, body: (text ? JSON.parse(text) : null) as unknown };
  };
  const api = async <T>(path: string, method = "GET", body?: unknown): Promise<T> => {
    const result = await call(path, method, body);
    if (result.status >= 300) throw new Error(`${gateway.label} ${method} ${path}: ${result.status} ${JSON.stringify(result.body).slice(0, 300)}`);
    return result.body as T;
  };
  const snapshot = () => api<Snapshot>("/api/snapshot");
  const items = async (id: string) => (await api<{ items: TranscriptItem[] }>(`/api/sessions/${id}/items`)).items;
  const idleAfter = (id: string, count: number) => wait(async () => (await items(id)).filter((item) => item.kind === "turnEnd").length >= count && (await snapshot()).sessions.find((session) => session.id === id)?.status === "idle");
  const prefs = (theme: "light" | "dark") => api("/api/prefs", "PUT", { prefs: { onboarding: "done", layoutScope: "global", startScreen: "last", sidebar: true, theme } });
  return { call, api, snapshot, items, idleAfter, prefs };
};

/** The giver: a project with a note, 팀 꾸리기 with the stand-in creator, the plan approved; its run paused at once. */
async function giverTeam(gateway: Gateway, title: string) {
  const g = caller(gateway);
  const work = await g.api<{ id: string }>("/api/works", "POST", { title, cwd: null });
  await g.api(`/api/works/${work.id}`, "PATCH", { title });
  const page = await g.api<ProjectPage>(`/api/projects/${work.id}`);
  await g.api<ProjectWrite>(`/api/projects/${work.id}/body`, "PUT", { body: `# ${title}\n\n목표: HNMR 측정 재신청에 필요한 수정 요청서를 완성한다.\n`, baseRevision: page.note.revision });
  const cwd = (await g.snapshot()).works.find((entry) => entry.id === work.id)!.cwd;
  const started = await g.api<{ proposal: { id: string }; session: Session }>("/api/bots/creators", "POST", { entrance: "team", workId: work.id, activate: true });
  await g.idleAfter(started.session.id, 1);
  const first = await g.api<ProposalView>(`/api/bots/proposals/${started.proposal.id}`);
  await g.api(`/api/bots/proposals/${started.proposal.id}/answers`, "POST", { questionId: "end", answer: "요청서 준비까지", hash: first.proposal.revisions.at(-1)!.hash });
  await g.idleAfter(started.session.id, 2);
  const cards = () => g.api<CardsList>("/api/bots/cards");
  await wait(async () => (await cards()).cards.some((card) => card.kind === "plan_approval" && card.subject.proposalId === started.proposal.id));
  const plan = (await cards()).cards.find((card) => card.kind === "plan_approval" && card.subject.proposalId === started.proposal.id)!;
  await g.api<CardDecision>(`/api/bots/cards/${encodeURIComponent(plan.id)}/decide`, "POST", { choiceId: "approve", revision: plan.revision });
  await wait(async () => (await g.api<{ id: string }[]>(`/api/bots/runs?workId=${work.id}`)).length > 0);
  const runId = (await g.api<{ id: string }[]>(`/api/bots/runs?workId=${work.id}`))[0]!.id;
  await g.api(`/api/bots/runs/${runId}/pause`, "POST", {});
  return { workId: work.id, cwd, proposalId: started.proposal.id, runId, creatorSession: started.session.id };
}

/** The text of every part of a zip (stored or deflated), read here independently of the gateway's reader. */
function zipTexts(bytes: Buffer): string {
  const texts: string[] = [];
  let at = 0;
  while (at + 30 <= bytes.length && bytes.readUInt32LE(at) === 0x04034b50) {
    const method = bytes.readUInt16LE(at + 8), packed = bytes.readUInt32LE(at + 18), nameLength = bytes.readUInt16LE(at + 26), extra = bytes.readUInt16LE(at + 28);
    const data = bytes.subarray(at + 30 + nameLength + extra, at + 30 + nameLength + extra + packed);
    texts.push((method === 8 ? inflateRawSync(data) : data).toString("utf8"));
    at += 30 + nameLength + extra + packed;
  }
  return texts.join("\n");
}
const CREDENTIAL = /\b(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{36,}|xox[a-z]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|\d+:[A-Za-z0-9_-]{30,})/;
const ABSOLUTE = /(^|[\s"'(])(\/(?:home|Users|tmp|var|data|srv|etc|root)\/|~\/|[A-Za-z]:\\)/m;

async function finishRun(r: ReturnType<typeof caller>, runId: string) {
  return wait(async () => {
    const view = await r.api<RunView>(`/api/bots/runs/${runId}`);
    return view.run.state === "done" || view.run.steps.every((step) => step.state === "verified" || step.state === "skipped");
  }, 300_000);
}

async function gatewayPart() {
  const giver = await startGateway("giver");
  const receiver = await startGateway("receiver");
  const g = caller(giver), r = caller(receiver);
  // ── G1 ──
  const made = await giverTeam(giver, "HNMR 재도전 준비");
  check("G1: the giver's team is made from an approved plan (run paused)", Boolean(made.runId));
  // ── G2 ──
  const preview = await g.api<ExportPreview>("/api/bots/handon/export", "POST", { kind: "team", workId: made.workId });
  writeFileSync(join(out, "g2-export-preview.json"), JSON.stringify(preview, null, 1));
  check("G2: the export summary lists the parts with sizes and names 허락 범위 as left out; nothing blocked",
    preview.token !== null && preview.blocked.length === 0 && preview.parts.some((entry) => entry.path === "읽어 보기.md" && entry.bytes > 0) && preview.parts.some((entry) => entry.path.startsWith("역할/")) && preview.leftOut.some((entry) => entry.what === "허락 범위"),
    preview.parts.map((entry) => `${entry.path} ${entry.bytes}`).join(", "));
  const file = (await g.call(`/api/bots/handon/export/${preview.token}/file`)).body as Buffer;
  writeFileSync(join(out, "bundle.zip"), file);
  const saved = await g.api<{ path: string; bytes: number }>(`/api/bots/handon/export/${preview.token}/save`, "POST", { path: join(out, "bundle-saved.zip") });
  check("G2: one press writes exactly the previewed file where chosen", Buffer.isBuffer(file) && file.length === preview.bytes && readFileSync(saved.path).equals(file));
  const text = zipTexts(file);
  writeFileSync(join(out, "bundle-text.md"), text);
  const giverGrant = (await g.api<{ grants: ApprovalGrant[] }>(`/api/grants?workId=${made.workId}`)).grants[0];
  const giverIds = [made.workId, made.proposalId, made.runId, made.creatorSession, giverGrant?.id ?? "-"];
  check("G2 / HC-20: the file holds no grant, no credential-shaped string, no absolute path, none of the giver's ids or folders",
    !CREDENTIAL.test(text) && !ABSOLUTE.test(text) && !text.includes(giver.dataDir) && !text.includes(made.cwd) && giverIds.every((id) => !text.includes(id)) && !/"grant"|"commands"|"allow"|"engines"|"budget"/.test(text),
    `${text.length} chars`);
  // ── G3 ──
  const imported = await r.api<ImportPreview>("/api/bots/handon/import", "POST", { data: file.toString("base64") });
  writeFileSync(join(out, "g3-import-preview.json"), JSON.stringify(imported, null, 1));
  check("G3: the preview shows every role note in full and what this machine lacks; it makes nothing",
    imported.roleNotes.length >= 2 && imported.roleNotes.every((note) => note.text.includes("맡은 책임:")) && imported.needs.length > 0 && (await r.api<unknown[]>("/api/bots/proposals")).length === 0);
  const hostile = await r.call("/api/bots/handon/import", "POST", { data: Buffer.concat([file, Buffer.from("PK glued")]).toString("base64") });
  check("G3: a changed file is refused with one plain line", hostile.status === 422 && JSON.stringify(hostile.body).includes("받지 않았습니다"), JSON.stringify(hostile.body).slice(0, 120));
  const accepted = await r.api<ImportAccepted>(`/api/bots/handon/import/${imported.token}/accept`, "POST", {});
  const grantsAfter = (await r.api<{ grants: ApprovalGrant[] }>("/api/grants")).grants;
  check("G3 / HC-20: 「들이기」 → a proposal to approve, no grant on the receiver",
    Boolean(accepted.proposalId && accepted.hash) && grantsAfter.length === 0 && (accepted.plan ?? "").includes("허락 범위"), `grants ${grantsAfter.length}`);
  const keptMain = await r.api<{ text: string; sha256: string }>(`/api/bots/handon/received/${accepted.received.id}/main`);
  check("G3: the received file is kept as received (받은 그대로)", keptMain.sha256 === imported.sha256 && keptMain.text === imported.main);
  // ── G4 ──
  const approval = await r.api<ProposalApproval>(`/api/bots/proposals/${accepted.proposalId}/approve`, "POST", { hash: accepted.hash });
  const workId = approval.provision?.workId ?? "";
  await wait(async () => (await r.api<Team[]>(`/api/bots/teams?workId=${workId}`)).some((team) => team.state === "active"), 60_000);
  const grantNow = (await r.api<{ grants: ApprovalGrant[] }>(`/api/grants?workId=${workId}`)).grants;
  check("G4: the receiver's own approval made the team and ITS grant (narrowest draft); no run yet",
    Boolean(workId) && grantNow.length === 1 && grantNow[0]!.files.read === "project" && grantNow[0]!.network.fetch === "none" && grantNow[0]!.commands.allow.length === 0 && (await r.api<unknown[]>(`/api/bots/runs?workId=${workId}`)).length === 0,
    grantNow.map((grant) => JSON.stringify(grant.commands)).join(" "));
  const user = await r.api<UserTeam>(`/api/bots/handon/teams/${workId}`);
  check("G4: the received team opens in the user's view with the plan's example and a request line", user.view === "user" && user.canRequest && user.example.startsWith("예: ") && Boolean(user.received));
  const started = await r.api<{ runId: string }>(`/api/bots/handon/teams/${workId}/request`, "POST", { text: "이번 주 업체 회신으로 요청표를 맞춰 주세요" });
  const run = await r.api<RunView>(`/api/bots/runs/${started.runId}`);
  check("G4 / HC-20: one request line → a run of the approved plan carrying the words", run.run.request?.text === "이번 주 업체 회신으로 요청표를 맞춰 주세요" && run.run.revisionHash === accepted.hash);
  const busy = await r.call(`/api/bots/handon/teams/${workId}/request`, "POST", { text: "하나 더" });
  check("G4: while it runs, another request says so and starts nothing", busy.status === 409 && (await r.api<unknown[]>(`/api/bots/runs?workId=${workId}`)).length === 1);
  // ── G5 ──
  const finished = await finishRun(r, started.runId);
  const end = await r.api<RunView>(`/api/bots/runs/${started.runId}`);
  check("G5: the stand-in members do the steps to the end", finished, end.run.steps.map((step) => `${step.seq}:${step.state}`).join(" "));
  const outputs = await r.api<RunResults>(`/api/bots/runs/${started.runId}/results`);
  check("G5: a result with its four facts", outputs.results.length > 0 && outputs.results.every((entry) => entry.facts.length === 4), outputs.results.map((entry) => entry.name).join(", "));
  const gaps = await r.api<GapsPage>(`/api/bots/handon/gaps/${workId}`);
  writeFileSync(join(out, "g5-gaps.md"), gaps.markdown);
  check("G5: the gaps page exists for the received team (by rule from the record; only the person's stops are listed)", gaps.reason === "received" && gaps.markdown.startsWith("# 여기서 설명이 모자랐습니다"), `${gaps.steps.length} steps with items`);
  // ── G6 ──
  const reads = async () => Promise.all([`/api/bots/runs/${started.runId}`, `/api/bots/runs?workId=${workId}`, `/api/bots/teams?workId=${workId}`, `/api/bots/journal/${workId}`].map((path) => r.api(path)));
  await r.api("/api/bots/handon/view", "POST", { kind: "team", workId, view: "user" });
  const inUser = JSON.stringify(await reads());
  await r.api("/api/bots/handon/view", "POST", { kind: "team", workId, view: "maker" });
  const inMaker = JSON.stringify(await reads());
  check("G6: the view is not access control — the run routes answer the same in both views", inUser === inMaker);
  const device = await r.call("/api/bots/handon/export", "POST", { kind: "team", workId }, { "x-workbench-device": "phone-1" });
  check("G6: a paired device is refused on the handon routes", device.status === 403);
  await stopAll();
}

let page = null as unknown as Page;
const shotNames: string[] = [];
const shot = async (name: string) => { if (!shots) return; await page.screenshot({ path: join(out, `${name}.png`) }); shotNames.push(name); };
const shown = (selector: string, text?: string | RegExp) => (text ? page.locator(`${selector}:visible`, { hasText: text }) : page.locator(`${selector}:visible`)).first();
const visible = (selector: string, text?: string | RegExp, ms = 60_000) => wait(async () => (await (text ? page.locator(`${selector}:visible`, { hasText: text }) : page.locator(`${selector}:visible`)).count()) > 0, ms);
async function openProject(title: string) {
  await page.getByRole("button", { name: "프로젝트", exact: true }).click();
  if (await page.locator(".nav-project-name:visible", { hasText: title }).count()) return;
  if (await page.locator(".nav-back:visible").count()) await shown(".nav-back").click();
  await shown(".side-row", title).click();
  await shown(".nav-project-name", title).waitFor({ timeout: 30_000 });
}
async function openNote(title: string) { await openProject(title); await shown(".nav-note").click(); await shown(".pn-figures").waitFor({ timeout: 30_000 }); }
let browser: import("playwright-core").Browser | null = null;

async function screenPart() {
  const giver = await startGateway("giver");
  const receiver = await startGateway("receiver");
  const g = caller(giver), r = caller(receiver);
  await g.prefs("light"); await r.prefs("light");
  const TITLE = "HNMR 재도전 준비";
  const made = await giverTeam(giver, TITLE);
  const { chromium } = await import("playwright-core");
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, locale: "ko-KR", colorScheme: "light", acceptDownloads: true });
  page = await context.newPage();
  // ── S1. giving: the maker's bar → 건네기 → the summary → 파일로 저장 (a browser's download) ──
  await page.addInitScript((id) => localStorage.setItem("workbench.lastWork", id), made.workId);
  await page.goto(`${giver.url}/?token=${giver.token}`);
  await page.locator(".nav-rail").waitFor({ timeout: 60_000 });
  await openNote(TITLE);
  check("S1: the team made here opens in the maker's view, with the switch, 건네기 and 막힌 자리 above it", await visible("[data-handon-view=\"maker\"]", "만드는 사람의 보기") && await visible(".team-page [aria-label=\"팀원\"]"));
  await shown("[data-handon-view=\"maker\"]").scrollIntoViewIfNeeded();
  await shot("01-만드는-사람의-보기");
  await shown("[data-handon-view=\"maker\"] [data-export-open]").click();
  check("S1: the export summary lists the parts with sizes and what is left out", await visible("[data-handon-export] [data-export-parts]", "역할/01.md") && await visible("[data-handon-export] [data-export-left-out]", "허락 범위"));
  await shot("02-건네기-요약");
  const download = page.waitForEvent("download", { timeout: 30_000 });
  await shown("[data-export-save]").click();
  const bundlePath = join(out, "screen-bundle.zip");
  await (await download).saveAs(bundlePath);
  check("S1: 「파일로 저장」 hands over the file (one press)", readFileSync(bundlePath).length > 1000);
  // ── S2. receiving on the other gateway: 전문가 메뉴 → 건네받은 묶음 들이기 → preview → 들이기 → plan → 승인 ──
  const second = await context.newPage();
  page = second;
  await page.goto(`${receiver.url}/?token=${receiver.token}`);
  await page.locator(".nav-rail").waitFor({ timeout: 60_000 });
  await page.getByRole("button", { name: "프로젝트", exact: true }).click();
  await shown("[data-experts-more]").click();
  await shown("[data-import-open]").click();
  await page.locator("[data-import-file]").setInputFiles(bundlePath);
  check("S2: the preview shows the role notes in full with 「이 글은 팀원에게 지시가 됩니다. 읽어 보세요」 and what this PC lacks",
    await visible("[data-handon-import=\"preview\"]", "이 글은 팀원에게 지시가 됩니다. 읽어 보세요") && (await page.locator("[data-role-note]").count()) >= 2 && await visible("[data-import-needs]"));
  await shot("03-들이기-미리보기");
  await shown("[data-import-accept]").click();
  check("S2: 「들이기」 → the plan with the 허락 범위 this PC would give and 「승인하고 팀 만들기」", await visible("[data-import-plan]", "허락 범위") && await visible("[data-import-approve]"));
  await shot("04-들인-뒤-승인");
  await shown("[data-import-approve]").click();
  check("S2: approved by the receiver → the team is made", await visible("[data-import-done]", "팀을 만들었습니다", 60_000));
  await shown(".handon-keys .text-button", "닫기").click();
  // The new project is named by the received plan's title (the giver's project title is not in the bundle).
  await wait(async () => (await r.api<Team[]>("/api/bots/teams")).some((team) => team.state === "active"), 60_000);
  const workId = (await r.api<Team[]>("/api/bots/teams")).find((team) => team.state === "active")!.workId;
  const RECEIVED = (await r.snapshot()).works.find((work) => work.id === workId)!.title;
  check("S2: the new project on the receiver is named by the plan, not by the giver's project", RECEIVED !== "" && RECEIVED !== TITLE, RECEIVED);
  // ── S3. the user's view: one request line ──
  await openNote(RECEIVED);
  check("S3: the received team opens in the user's view (「무엇을 맡길까요」 with the plan's own example)", await visible("[data-handon-view=\"user\"] [data-request-line]", "무엇을 맡길까요") && ((await shown("#handon-request-input").getAttribute("placeholder")) ?? "").startsWith("예: "));
  await shot("05-쓰는-사람의-보기");
  await shown("#handon-request-input").fill("이번 주 업체 회신으로 요청표를 맞춰 주세요");
  await shown("[data-request-send]").click();
  check("S3: 「맡기기」 → a run of the approved plan with those words", await wait(async () => (await r.api<{ id: string; request?: { text: string } }[]>(`/api/bots/runs?workId=${workId}`)).some((run) => run.request?.text === "이번 주 업체 회신으로 요청표를 맞춰 주세요"), 30_000));
  const runId = (await r.api<{ id: string }[]>(`/api/bots/runs?workId=${workId}`))[0]!.id;
  check("S3: progress as one quiet line, then the result with 열기 and its facts", await finishRun(r, runId) && await visible("[data-user-results] [data-user-open]", "열기", 60_000) && await visible("[data-user-progress]"));
  await shown("[data-user-results]").scrollIntoViewIfNeeded().catch(() => undefined);
  await shot("06-결과");
  // ── S4. 안을 열어 보기 (one key, no warning) and 막힌 자리 ──
  await shown("[data-view-maker]").click();
  check("S4: 「안을 열어 보기」 opens the maker's view at once (no dialog)", await visible("[data-handon-view=\"maker\"]") && (await page.locator("[role=\"dialog\"]:visible").count()) === 0);
  await shot("07-안을-열어-보기");
  await shown("[data-handon-view=\"maker\"] [data-gaps-open]").click();
  check("S4: 막힌 자리 — the list by rule (received)", await visible("[data-handon-gaps]", "여기서 설명이 모자랐습니다"));
  await shot("08-막힌-자리");
  await shown(".handon-keys .text-button", "닫기").click();
  await shown("[data-handon-view=\"maker\"] [data-received-open]").click();
  check("S4: 받은 그대로 — the received file's own text, read-only", await visible("[data-received-sheet] .handon-md", "이 묶음에 들어 있지 않은 것"));
  await shot("09-받은-그대로");
  await shown(".handon-keys .text-button", "닫기").click();
  if (shots) {
    await r.prefs("dark");
    await page.reload(); await page.locator(".nav-rail").waitFor({ timeout: 60_000 });
    await openNote(RECEIVED);
    await shown("[data-view-user]").click();
    await visible("[data-handon-view=\"user\"]");
    await shot("05d-쓰는-사람의-보기-어둡게");
    await shown("[data-gaps-open]").click(); await visible("[data-handon-gaps]");
    await shot("08d-막힌-자리-어둡게");
    await shown(".handon-keys .text-button", "닫기").click();
    await page.getByRole("button", { name: "프로젝트", exact: true }).click();
    await shown("[data-experts-more]").click();
    await shown("[data-import-open]").click();
    await page.locator("[data-import-file]").setInputFiles(bundlePath);
    await visible("[data-handon-import=\"preview\"]");
    await shot("03d-들이기-미리보기-어둡게");
    await shown(".handon-keys .text-button", "그만두기").click();
    await r.prefs("light");
    page = await context.newPage();
    await g.prefs("dark");
    await page.goto(`${giver.url}/?token=${giver.token}`);
    await page.locator(".nav-rail").waitFor({ timeout: 60_000 });
    await openNote(TITLE);
    await shown("[data-handon-view=\"maker\"] [data-export-open]").click();
    await visible("[data-handon-export] [data-export-parts]");
    await shot("02d-건네기-요약-어둡게");
    await g.prefs("light");
  }
  writeFileSync(join(out, "shots.json"), JSON.stringify(shotNames));
}

try {
  if (part === "gateway" || part === "all") await gatewayPart();
  if (part === "screen" || part === "all") await screenPart();
} catch (error) {
  check("the rig ran to the end", false, error instanceof Error ? error.message.split("\n")[0]! : String(error));
  if (shots) await page?.screenshot({ path: join(out, "zz-failed.png") }).catch(() => undefined);
} finally {
  await (browser as import("playwright-core").Browser | null)?.close().catch(() => undefined);
  await stopAll();
}
const failed = results.filter((ok) => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
