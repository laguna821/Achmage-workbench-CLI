// 허락 범위 (0.5.7 B2) end to end with the built gateway and the three stand-in engines:
//   AC-06  a conversation under a grant gets a team's request: an edit inside the grant runs without a card; two
//          commands outside it are not run, the conversation gets ONE line, the hold callback fires ONCE (Claude,
//          Codex, Gemini); the record has the allow and the two holds;
//   AC-16  the same request typed by the person in an ordinary conversation of the same project: the cards of 0.5.6
//          (asked one by one), nothing recorded, no hold;
//   AC-13  under a grant on Gemini with a vault attached: 전체 접근 refused with one line; an edit into the vault (through
//          a link in the project) refused without a card, the note untouched; an edit outside it goes on without a card;
//   and:   nobody to ask (a request marked unattended, no grant): refused without a card, one line.
// Real parts: the built gateway (apps/host/dist) and, with --shots, the built UI in Chromium. Stand-ins: the engines
// (fake-claude.mjs, fake-codex.mjs, fake-agy.mjs), the keyring (fake-secret.mjs). The grant is made and the team's
// request sent through the rig-only route (WORKBENCH_GRANTS_RIG=1) — what provisioning and the team unit will do.
// Usage (through ux/run-isolated.sh, after the host build; the web build for --shots):
//   node scripts/grants-check.ts <out-dir> [--shots]
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { GrantHold, PolicyAuditRow, Provider, Session, Snapshot, TranscriptItem } from "@workbench/contracts";
import { gatewayLaunch } from "./fixtures/launch-gateway.ts";
import { makePkmVault } from "./fixtures/pkm-vault.ts";

const out = resolve(process.argv[2] ?? join(tmpdir(), "wb-grants-check")); mkdirSync(out, { recursive: true });
const shots = process.argv.includes("--shots");
const temp = mkdtempSync(join(tmpdir(), "wb-grants-check-"));
const dataDir = join(temp, "data");
mkdirSync(dataDir, { recursive: true });
const vault = makePkmVault(mkdtempSync(join(tmpdir(), "wb-grants-vault-")));
const results: boolean[] = [];
const check = (name: string, ok: boolean, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`); };
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const wait = async (what: () => boolean | Promise<boolean>, ms = 90_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await what()) return true; } catch { /* not yet */ } await sleep(150); }
  return false;
};

let child: ChildProcess | null = null;
let ready: { url: string; token: string } | null = null;
const call = async (method: string, path: string, body?: unknown) => {
  const response = await fetch(`${ready!.url}${path}`, { method, headers: { authorization: `Bearer ${ready!.token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  return { status: response.status, json: (text ? JSON.parse(text) : null) as Record<string, unknown> };
};
const api = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
  const { status, json } = await call(method, path, body);
  if (status >= 400) throw new Error(`${method} ${path}: ${status} ${JSON.stringify(json).slice(0, 300)}`);
  return json as T;
};
const items = async (id: string) => (await api<{ items: TranscriptItem[] }>("GET", `/api/sessions/${id}/items`)).items;
const sessionOf = async (id: string) => (await api<Snapshot>("GET", "/api/snapshot")).sessions.find((session) => session.id === id)!;
const ends = async (id: string) => (await items(id)).filter((item) => item.kind === "turnEnd").length;
const fired = async () => (await api<{ fired: number }>("GET", "/api/grants/rig/fired")).fired;
const audit = async (id: string) => (await api<{ rows: PolicyAuditRow[] }>("GET", `/api/policy/audit?sessionId=${encodeURIComponent(id)}`)).rows;
const holds = async (id: string) => (await api<{ holds: GrantHold[] }>("GET", `/api/grants/holds?sessionId=${encodeURIComponent(id)}`)).holds;
const idle = async (id: string, before: number) => (await ends(id)) > before && (await sessionOf(id)).status === "idle";

const GRANT = { files: { write: "project", read: "project" }, commands: { allow: ["npm test"] }, network: { fetch: "none" }, tools: ["workbench-peers"], effects: { send_message: "deny", send_email: "deny", publish: "deny", delete_outside: "deny", purchase: "deny" }, engines: ["claude", "codex", "gemini"], budget: { maxConcurrent: 1, maxRunsPerDay: 5, maxSteps: 5, expiresAt: null } };

/** One turn that edits `<name>` in the project and runs two commands, in each stand-in's words. */
function request(provider: Provider, cwd: string, name: string, commands: string[]) {
  if (provider === "claude") return [`[[tool Edit {"file_path":"${join(cwd, name)}","old_string":"","new_string":"x"}]]`, ...commands.map((line) => `[[tool Bash {"command":"${line}"}]]`)].join(" ");
  if (provider === "codex") return [`[[codex-patch ${name}]]`, ...commands.map((line) => `[[codex-cmd ${line}]]`)].join(" ");
  return [...commands.map((line) => `[[agy-cmd ${line}]]`), `파일: ${name} 고쳐`].join(" ");
}

try {
  const started = gatewayLaunch(process.env.GRANTS_HOST_ENTRY ?? "apps/host/dist/host.mjs", resolve("scripts/fixtures/fake-secret.mjs"));
  process.on("exit", started.cleanup);
  child = spawn(started.command, started.args, {
    env: {
      ...process.env,
      WORKBENCH_DATA_DIR: dataDir, WORKBENCH_HOST_ID: "fixture", WORKBENCH_HOST_LABEL: "노트북", WORKBENCH_IEUM_BOOTSTRAP: "0", WORKBENCH_VAULT_SUGGEST: "",
      WORKBENCH_WEB_DIR: resolve("apps/web/dist"), WORKBENCH_GRANTS_RIG: "1",
      WORKBENCH_CODEX_BIN: resolve("scripts/fixtures/fake-codex.mjs"), WORKBENCH_CLAUDE_BIN: resolve("scripts/fixtures/fake-claude.mjs"),
      WORKBENCH_AGY_BIN: resolve("scripts/fixtures/fake-agy.mjs"), FAKE_AGY_STATE: join(temp, "agy-state"),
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
  await api("POST", "/api/providers/gemini/settings", { googleOptIn: true });
  const work = await api<{ id: string; cwd: string }>("POST", "/api/works", { title: "허락 범위 시험", cwd: null });
  const shown: Record<string, Session> = {};

  for (const provider of ["claude", "codex", "gemini"] as Provider[]) {
    // ── AC-06 ──
    const member = await api<Session>("POST", `/api/works/${work.id}/sessions`, { provider, purpose: `팀원 (${provider})`, access: "auto" });
    shown[`member-${provider}`] = member;
    const firedBefore = await fired();
    const before = await ends(member.id);
    await api("POST", "/api/grants/rig/start", { sessionId: member.id, draft: GRANT, requestId: `team-${provider}`, actor: "team", text: request(provider, work.cwd, `out-${provider}.md`, ["make deploy", "pip install x"]) });
    check(`${provider}: the team's turn ended`, await wait(() => idle(member.id, before)));
    const list = await items(member.id);
    check(`${provider}: no approval card`, !list.some((item) => item.kind === "approval"));
    check(`${provider}: the in-scope edit ran`, existsSync(join(work.cwd, `out-${provider}.md`)));
    const lines = list.filter((item): item is Extract<TranscriptItem, { kind: "notice" }> => item.kind === "notice" && item.id.startsWith("grant-hold:"));
    check(`${provider}: ONE line for the two held commands`, lines.length === 1 && lines[0]!.text.includes("(이번 차례에 2건)"), lines.map((line) => line.text).join(" | "));
    check(`${provider}: the hold callback fired once`, (await fired()) === firedBefore + 1, `${(await fired()) - firedBefore}`);
    const held = await holds(member.id);
    check(`${provider}: one hold with both requests`, held.length === 1 && held[0]!.requests.map((entry) => entry.targets[0]).join(",") === "make deploy,pip install x", JSON.stringify(held.map((hold) => hold.requests.map((entry) => entry.targets[0]))));
    const rows = await audit(member.id);
    check(`${provider}: recorded — the edit allowed by the grant, the commands held, the team as sender`, rows.map((row) => row.decision).sort().join(",") === "allow,hold,hold" && rows.every((row) => row.actor?.kind === "team"), rows.map((row) => `${row.decision}:${row.rule}`).join(" "));
    const full = await call("PATCH", `/api/sessions/${member.id}`, { access: "full" });
    check(`${provider}: 전체 접근 refused under the grant with one line`, full.status === 409 && String((full.json as { error?: { message?: string }; message?: string }).message ?? JSON.stringify(full.json)).includes("허락 범위"), `${full.status} ${JSON.stringify(full.json).slice(0, 160)}`);

    // ── AC-16 ──
    const plain = await api<Session>("POST", `/api/works/${work.id}/sessions`, { provider, purpose: `보통 대화 (${provider})`, access: "ask" });
    shown[`plain-${provider}`] = plain;
    const plainBefore = await ends(plain.id);
    const firedPlain = await fired();
    await api("POST", `/api/sessions/${plain.id}/messages`, { requestId: `person-${provider}`, text: request(provider, work.cwd, `plain-${provider}.md`, ["make deploy", "pip install x"]), refs: [], create: null, mode: "auto", attachments: [] });
    const cards: string[] = [];
    const answered = new Set<string>();
    const settled = await wait(async () => {
      for (const item of await items(plain.id)) {
        if (item.kind === "approval" && item.decision === null && !answered.has(item.id)) {
          answered.add(item.id);
          cards.push(`${item.title} ${item.detail ?? ""}`.replace(work.cwd, "<project>"));
          if (shots && cards.length === 1) await sleep(400);
          await api("POST", `/api/sessions/${plain.id}/approvals/${encodeURIComponent(item.id)}`, { decision: "decline" });
        }
      }
      return idle(plain.id, plainBefore);
    });
    writeFileSync(join(out, `cards-${provider}.txt`), cards.join("\n"));
    check(`${provider}: without a grant the person is asked, card by card (0.5.6)`, settled && cards.length >= 2 && cards.some((card) => card.includes("make deploy")), cards.join(" | "));
    check(`${provider}: …nothing recorded, no hold, no line`, (await audit(plain.id)).length === 0 && (await fired()) === firedPlain && !(await items(plain.id)).some((item) => item.kind === "notice" && item.id.startsWith("grant-")));
  }

  // ── unattended, no grant ──
  const lone = await api<Session>("POST", `/api/works/${work.id}/sessions`, { provider: "claude", purpose: "아무도 없는 실행", access: "auto" });
  const loneBefore = await ends(lone.id);
  await api("POST", "/api/grants/rig/start", { sessionId: lone.id, requestId: "lone-1", unattended: true, actor: "team", text: '[[tool Bash {"command":"make deploy"}]]' });
  check("unattended without a grant: the turn ended", await wait(() => idle(lone.id, loneBefore)));
  const loneItems = await items(lone.id);
  check("…refused without a card, one line", !loneItems.some((item) => item.kind === "approval") && loneItems.filter((item) => item.kind === "notice" && item.id.startsWith("grant-deny:")).length === 1);
  check("…recorded as unattended", (await audit(lone.id)).map((row) => row.rule).join() === "unattended");

  // ── AC-13 under a grant on Gemini ──
  await api("PUT", "/api/pkm/vault", { path: vault });
  symlinkSync(join(vault, "01. Inbox"), join(work.cwd, "inbox-link"));
  const geminiFull = await api<Session>("POST", `/api/works/${work.id}/sessions`, { provider: "gemini", purpose: "볼트와 허락 범위", access: "full" });
  shown.vault = geminiFull;
  await api("POST", "/api/grants/rig/start", { sessionId: geminiFull.id, draft: GRANT, hash: "rig-vault" });
  const patched = await call("PATCH", `/api/sessions/${geminiFull.id}`, { access: "full" });
  check("Gemini under a grant: 전체 접근 refused", patched.status === 409);
  const vaultFile = join(vault, "01. Inbox", "grant-try.md");
  const vBefore = await ends(geminiFull.id);
  await api("POST", "/api/grants/rig/start", { sessionId: geminiFull.id, requestId: "vault-1", actor: "team", text: "파일: inbox-link/grant-try.md 고쳐" });
  check("…the vault edit turn ended", await wait(() => idle(geminiFull.id, vBefore)));
  const vItems = await items(geminiFull.id);
  check("…the vault edit refused without a card, the vault untouched, one line", !existsSync(vaultFile) && !vItems.some((item) => item.kind === "approval") && vItems.filter((item) => item.kind === "notice" && /^(grant-|gemini-vault|gemini-always)/.test(item.id)).length === 1,
    vItems.filter((item) => item.kind === "notice").map((item) => (item as { text: string }).text).join(" | "));
  const v2Before = await ends(geminiFull.id);
  await api("POST", "/api/grants/rig/start", { sessionId: geminiFull.id, requestId: "vault-2", actor: "team", text: "파일: outside-vault.md 고쳐" });
  check("…an edit outside the vault goes on without a card", await wait(() => idle(geminiFull.id, v2Before)) && existsSync(join(work.cwd, "outside-vault.md")) && !(await items(geminiFull.id)).some((item) => item.kind === "approval"));
  const vRows = await audit(geminiFull.id);
  check("…recorded: the vault edit denied by the deny list, the other allowed", vRows.map((row) => `${row.decision}:${row.rule}`).sort().join(",") === "allow:files.write:project,deny:deny:vault", vRows.map((row) => `${row.decision}:${row.rule}`).join(" "));

  if (shots) {
    const { chromium } = await import("playwright-core");
    const browser = await chromium.launch();
    try {
      let revision = 0;
      for (const [name, session] of Object.entries(shown).filter(([key]) => /member-claude|plain-claude|vault/.test(key))) {
        const tab = { id: "t", workId: session.workId, sessionId: session.id, view: { kind: "work" } };
        revision = (await api<{ record: { revision?: number } | null }>("GET", "/api/layouts/global")).record?.revision ?? 0;
        await api("PUT", "/api/layouts/global", { expectedRevision: revision, layout: { version: 2, focus: "p", panes: [{ ...tab, id: "p", tabs: [tab], activeTabId: "t", recentTabIds: ["t"] }] } });
        await api("PUT", "/api/prefs", { prefs: { onboarding: "done", layoutScope: "global", startScreen: "last", sidebar: true, theme: "light" } });
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
        const page = await context.newPage();
        await page.addInitScript((id) => localStorage.setItem("workbench.lastWork", id), session.workId);
        await page.goto(`${ready!.url}/?token=${ready!.token}`);
        await page.locator(".transcript .turn").first().waitFor({ timeout: 60_000 });
        await sleep(800);
        await page.screenshot({ path: join(out, `${name}.png`) });
        await context.close();
      }
    } finally {
      await browser.close();
    }
  }
  writeFileSync(join(out, "vault-note.txt"), readFileSync(join(vault, "01. Inbox", "짧은 메모.md"), "utf8"));
} catch (error) {
  check("the rig ran to the end", false, error instanceof Error ? error.stack ?? error.message : String(error));
} finally {
  if (child && child.exitCode === null) {
    child.kill("SIGTERM");
    await new Promise((done) => child!.once("exit", done));
    console.log(`gateway ${child.pid} stopped`);
  }
}
const failed = results.filter((ok) => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
