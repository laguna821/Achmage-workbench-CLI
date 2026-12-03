import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { BrowserEngineHooks } from "../browse.ts";
import { OutwardService } from "./outward-service.ts";
import { cleanProvisionRigs, newDir } from "./provision-kit.ts";
import { runRig, startedRun, type RunRig } from "./run-kit.ts";
import { teamCommands, TeamTool } from "./team-tool.ts";

// 0.5.8 unit 53b, review F9: `workbench-team draft` reads its JSON in the engine's own process — only a regular file
// inside the project (the working folder), and never more than the tool's input limit (a device, a FIFO, /proc, or an
// endless standard input are refused quickly instead of filling memory). The draft itself is the gateway's (tested
// elsewhere); here only the wrapper's reading.

const kits: RunRig[] = [];
const tools: TeamTool[] = [];
afterEach(async () => { for (const tool of tools.splice(0)) tool.close(); for (const kit of kits.splice(0)) kit.runs.close(); await cleanProvisionRigs(); });

const base: BrowserEngineHooks = {
  pathDirs: () => ["/base/bin"], sessionEnv: () => ({ BASE: "1" }), instructions: () => null, offNote: () => "", allowsCommand: () => false,
  writableRoots: () => ["/base/spool"], told: () => null, setTold: () => undefined, extraInstructions: () => "base tools",
};
type Out = { code: number; stdout: string; stderr: string; ms: number };
const cli = (bin: string, args: string[], env: Record<string, string | undefined>, cwd: string, input?: string | number): Promise<Out> => new Promise((done) => {
  const started = Date.now();
  const child = spawn(join(bin, "workbench-team"), args, { cwd, env: { PATH: process.env.PATH, ...env }, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] });
  let stdout = "", stderr = "";
  child.stdout!.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
  child.stderr!.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
  child.stdin?.on("error", () => undefined);
  if (typeof input === "string") child.stdin!.end(input);
  else if (typeof input === "number") { const chunk = Buffer.alloc(64 * 1024, 0x61); let sent = 0; const pump = () => { while (sent < input) { sent += chunk.length; if (!child.stdin!.write(chunk)) { child.stdin!.once("drain", pump); return; } } child.stdin!.end(); }; pump(); }
  child.on("close", (code) => done({ code: code ?? 1, stdout, stderr, ms: Date.now() - started }));
});

describe("F9: draft --file reads only a regular file inside the project, bounded", () => {
  it("refuses a device, a file outside the working folder and an endless standard input; takes a file in the project", async () => {
    const t = runRig(newDir());
    kits.push(t);
    const { member, cwd } = await startedRun(t);
    const outward = new OutwardService({ store: t.store.outward, runs: t.runs, works: () => t.manager.view.works, sessions: () => t.manager.view.sessions, team: (id) => t.store.bots.provisions.team(id), scrub: (text) => text, filesDir: join(t.dir, "outward-files") });
    const tool = new TeamTool({ dataDir: join(t.dir, "data"), sessions: () => t.manager.view.sessions, bus: t.bus, commands: teamCommands(t.runs, outward), hide: () => undefined, released: (session) => t.provisions.releasedFor(session), pollMs: 20 });
    tools.push(tool);
    const worker = t.manager.view.sessions.get(member("자료 점검"))!;
    const env = tool.hooks(base).sessionEnv(worker);
    mkdirSync(cwd, { recursive: true });
    const device = await cli(tool.bin, ["draft", "--file", "/dev/zero"], env, cwd);
    expect(device.code).toBe(1);
    expect(device.stderr).toContain("프로젝트 폴더 안의 보통 파일");
    writeFileSync(join(t.dir, "밖.json"), "{}");
    const outside = await cli(tool.bin, ["draft", "--file", join(t.dir, "밖.json")], env, cwd);
    expect(outside.code).toBe(1);
    expect(outside.stderr).toContain("프로젝트 폴더 안의 보통 파일");
    const endless = await cli(tool.bin, ["draft"], env, cwd, 2 * 1024 * 1024);
    expect(endless.code).toBe(1);
    expect(endless.stderr).toContain("초안이 너무 큽니다");
    writeFileSync(join(cwd, "초안.json"), JSON.stringify({ kind: "메일", to: ["a@example.org"], subject: "견적", body: "부탁드립니다." }));
    const ok = await cli(tool.bin, ["draft", "--file", "초안.json"], env, cwd);
    expect(ok.stderr).toBe("");
    expect(ok.stdout).toContain("초안을 올렸습니다(판 1)");
  }, 60_000);
});
