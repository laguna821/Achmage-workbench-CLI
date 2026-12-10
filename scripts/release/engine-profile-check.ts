// Two installed gateways open the same disposable user profile. No machine account is used.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Artifact, ProviderStatus, Session, Snapshot, Work } from "@workbench/contracts";
import { client, startGateway, type Gateway } from "../setup-gateway.ts";

const [previous, candidate] = process.argv.slice(2);
if (!previous || !candidate) throw Error("Pass the previous and candidate installed resources folders.");
const fixtures = resolve(dirname(fileURLToPath(import.meta.url)), "../fixtures");
const root = mkdtempSync(join(tmpdir(), "wb-profile-"));
const env = { WORKBENCH_AGY_BIN: join(fixtures, "fake-agy.mjs"), WORKBENCH_CLAUDE_BIN: join(fixtures, "fake-claude.mjs"),
  WORKBENCH_CODEX_BIN: join(fixtures, "fake-codex.mjs"), FAKE_MODEL_REQUEST_LOG: join(root, "model.log"), FAKE_AGY_STATE: join(root, "agy"), WORKBENCH_SHELL_PATH: "0" };
let gateway: Gateway | null = null;
async function launch(app: string) {
  if (gateway) await gateway.stop();
  gateway = await startGateway(app, env, join(root, "data"));
  return client(gateway).call;
}
async function check() {
  const old = await launch(previous!);
  const folder = join(root, "project");
  mkdirSync(folder);
  const work = await old<Work>("POST", "/api/works", { title: "기존 프로젝트", cwd: folder });
  const first = await old<Session>("POST", "/api/works/" + work.id + "/sessions", { provider: "codex", purpose: "기존 대화", model: "fake-model", effort: "medium" });
  const path = join(folder, "notes.html"), companion = join(folder, "notes_files");
  mkdirSync(companion);
  writeFileSync(join(companion, "unrelated.txt"), "keep");
  writeFileSync(path, "<p>원본</p>");
  const doc = await old<Artifact>("POST", "/api/works/" + work.id + "/artifacts", { path });
  const next = await launch(candidate!);
  const snapshot = await next<Snapshot>("GET", "/api/snapshot");
  assert(snapshot.works.some(w => w.id === work.id));
  assert(snapshot.sessions.some(s => s.id === first.id && s.model === "fake-model" && s.effort === "medium"));
  assert(snapshot.artifacts.some(a => a.id === doc.id));
  await next("POST", "/api/providers/gemini/settings", { googleOptIn: true });
  const engines = await next<ProviderStatus[]>("POST", "/api/providers/refresh?provider=gemini&catalog=live", {});
  assert(engines.some(s => s.provider === "gemini" && s.models.some(m => m.id === "standin-pro")));
  await next("POST", "/api/providers/model-default", { provider: "codex", choice: { model: "fake-model", effort: "medium" } });
  const again = await launch(candidate!);
  const chat = await again<Session>("POST", "/api/works/" + work.id + "/sessions", { provider: "codex", purpose: "새 대화" });
  assert.deepEqual(chat.modelDefault, { model: "fake-model", effort: "medium" });
  await again("POST", "/api/sessions/" + chat.id + "/messages", { requestId: "check-model", text: "안녕하세요" });
  const until = Date.now() + 45000;
  let finished = false;
  while (!finished && Date.now() < until) {
    await new Promise(resolve => setTimeout(resolve, 200));
    const feed = await again<{ items: { kind: string }[] }>("GET", "/api/sessions/" + chat.id + "/items");
    finished = feed.items.some(item => item.kind === "turnEnd") && (await again<Snapshot>("GET", "/api/snapshot")).sessions.some(s => s.id === chat.id && s.status === "idle");
  }
  assert(finished, "test provider did not finish");
  assert.deepEqual(JSON.parse(readFileSync(env.FAKE_MODEL_REQUEST_LOG, "utf8").trim().split("\n").at(-1)!), { model: "fake-model", effort: "medium" });
  await again("DELETE", "/api/sessions/" + chat.id);
  const removed = await again<Artifact>("POST", "/api/artifacts/" + doc.id + "/remove", { action: "system-trash" });
  assert.equal(removed.removed?.systemTrash, true);
  assert(!existsSync(path));
  assert.equal(readFileSync(join(companion, "unrelated.txt"), "utf8"), "keep");
  assert((await again<Snapshot>("GET", "/api/snapshot")).sessions.some(s => s.id === first.id));
  console.log("PASS · existing previous-release profile, Gemini model catalog, persisted model + effort, single conversation and native recycle");
}
try { await check(); } finally {
  if (gateway) await (gateway as Gateway).stop();
  rmSync(root, { recursive: true, force: true });
}
