// First-run check of an installed app (release.yml, Windows and macOS; scripts/setup-check.ts runs
// the same on Linux): the bundled gateway on the bundled Node, with stand-in engines installed the
// ways people install them — an npm global install (codex.cmd/claude.cmd shims) on Windows,
// Homebrew and Claude Code's own installer on macOS, npm's prefix and ~/.local/bin on Linux —
// and a GUI app's short PATH. Checked through the API: both engines found (and where), both
// answer a request, the original document engines ship with the app and work (text view and
// page pictures of a .docx, a .pptx and a .hwpx, a PDF page edit), and compiled web assets ship.
// Usage: node scripts/setup-smoke.ts <app resources folder> [out folder]
//   Windows: %LOCALAPPDATA%\Achmage Workbench   macOS: …/Achmage Workbench.app/Contents/Resources

import { spawnSync, execFileSync } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ProviderStatus, Session, Snapshot, TranscriptItem, Work } from "@workbench/contracts";

import { appLayout, client, startGateway, type Gateway } from "./setup-gateway.ts";
import bundle from "../packaging/bundled-apps.json" with { type: "json" };
import { checkFastFindInstalled } from "./fast-find-installed.ts";
export { appLayout, client, startGateway, type Gateway } from "./setup-gateway.ts";

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, "fixtures");

export type Result = { step: string; ok: boolean; detail: string };
/** npm's .cmd shim for a JavaScript bin (cmd-shim), as `npm install -g` writes it. */
const cmdShim = (target: string) =>
  `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${target}" %*\r\n`;

/**
 * The modules a stand-in engine imports (`./x.mjs`, followed through their own imports), found by reading the files —
 * the same rule as scripts/fixtures/stand-in-helpers.mjs (a hand-kept list was forgotten in 0.5.2 and again in 0.5.7).
 */
function standInHelpers(entries: string[]): string[] {
  const found = new Set<string>(), queue = [...entries];
  while (queue.length) {
    const text = readFileSync(join(fixtures, queue.pop()!), "utf8");
    for (const match of text.matchAll(/(?:from\s+|import\s*\(\s*)"\.\/([A-Za-z0-9._-]+\.mjs)"/g)) {
      if (found.has(match[1]!) || entries.includes(match[1]!)) continue;
      found.add(match[1]!); queue.push(match[1]!);
    }
  }
  return [...found].sort();
}

/** A package folder with a stand-in engine as its JavaScript entry. */
function standInPackage(dir: string, name: string, entry: string, fake: string) {
  mkdirSync(dirname(join(dir, entry)), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version: "0.0.0-fake", type: "module" }));
  copyFileSync(join(fixtures, fake), join(dir, entry));
  // The modules the stand-in engines import, next to them.
  for (const helper of standInHelpers([fake])) copyFileSync(join(fixtures, helper), join(dirname(join(dir, entry)), helper));
  return join(dir, entry);
}

/**
 * Stand-in engines where real installs put them, and the environment a GUI app starts with.
 * `expect` is how each engine should be reported as found.
 */
export function installStandIns(root: string, platform: NodeJS.Platform = process.platform) {
  const env: Record<string, string> = { WORKBENCH_SHELL_PATH: "0", WORKBENCH_AGY_BIN: join(fixtures, "fake-agy.mjs"), FAKE_AGY_STATE: join(root, "agy-state") };
  const cleanup: string[] = [];
  if (platform === "win32") {
    // npm install -g @openai/codex @anthropic-ai/claude-code: shims in %APPDATA%\npm, on PATH.
    const npm = join(root, "AppData", "Roaming", "npm");
    standInPackage(join(npm, "node_modules", "@openai", "codex"), "@openai/codex", join("bin", "codex.js"), "fake-codex.mjs");
    standInPackage(join(npm, "node_modules", "@anthropic-ai", "claude-code"), "@anthropic-ai/claude-code", "cli.js", "fake-claude.mjs");
    writeFileSync(join(npm, "codex.cmd"), cmdShim("node_modules\\@openai\\codex\\bin\\codex.js"));
    writeFileSync(join(npm, "claude.cmd"), cmdShim("node_modules\\@anthropic-ai\\claude-code\\cli.js"));
    const system = process.env.SystemRoot ?? "C:\\Windows";
    Object.assign(env, { APPDATA: join(root, "AppData", "Roaming"), PATH: [join(system, "System32"), system, npm].join(";") });
    return { env, cleanup, expect: { codex: { origin: "npm", path: join(npm, "codex.cmd") }, claude: { origin: "npm", path: join(npm, "claude.cmd") } } };
  }
  if (platform === "darwin") {
    // Homebrew's bin (not on a Finder PATH) and Claude Code's installer (~/.local/bin/claude).
    const codex = standInPackage(join(root, "brew", "codex"), "codex", "codex.js", "fake-codex.mjs");
    const claude = standInPackage(join(root, "claude"), "claude", "claude.js", "fake-claude.mjs");
    const brew = "/opt/homebrew/bin/codex";
    const local = join(homedir(), ".local", "bin", "claude");
    mkdirSync(dirname(local), { recursive: true });
    for (const [link, target] of [
      [brew, codex],
      [local, claude],
    ] as const) {
      if (existsSync(link)) throw new Error(`${link} already exists; this check would hide a real engine`);
      symlinkSync(target, link);
      cleanup.push(link);
    }
    Object.assign(env, { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" });
    return { env, cleanup, expect: { codex: { origin: "homebrew", path: brew }, claude: { origin: "native", path: local } } };
  }
  // Linux: npm's global prefix (bin → lib/node_modules) and ~/.local/bin, an AppImage's PATH.
  const home = join(root, "home");
  const prefix = join(root, "npm-global");
  standInPackage(join(prefix, "lib", "node_modules", "@openai", "codex"), "@openai/codex", join("bin", "codex.js"), "fake-codex.mjs");
  mkdirSync(join(prefix, "bin"), { recursive: true });
  symlinkSync("../lib/node_modules/@openai/codex/bin/codex.js", join(prefix, "bin", "codex"));
  const claude = standInPackage(join(home, ".local", "share", "claude"), "claude", "claude.js", "fake-claude.mjs");
  mkdirSync(join(home, ".local", "bin"), { recursive: true });
  symlinkSync(claude, join(home, ".local", "bin", "claude"));
  // Newer than any real engine on the computer running the check (Codex takes the newest it finds).
  Object.assign(env, { HOME: home, PATH: [join(prefix, "bin"), "/usr/bin", "/bin"].join(":"), FAKE_CODEX_VERSION: "999.0.0" });
  return { env, cleanup, expect: { codex: { origin: "npm", path: join(prefix, "bin", "codex") }, claude: { origin: "native", path: join(home, ".local", "bin", "claude") } } };
}

const until = async (what: () => Promise<boolean>, timeout: number) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await what().catch(() => false)) return true;
    await new Promise((done) => setTimeout(done, 250));
  }
  return false;
};

/** A two-page PDF (Helvetica text), written by hand so the check needs no PDF library. */
export function minimalPdf() {
  const stream = "BT /F1 24 Tf 72 720 Td (Workbench) Tj ET";
  const page = "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 >>",
    page,
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    page,
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(out));
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

/** The checks; each result is recorded, a failure does not stop the others. */
export async function apiChecks(gateway: Gateway, app: string, expect: ReturnType<typeof installStandIns>["expect"], work: string, check: (step: string, ok: boolean, detail?: string) => void) {
  const { call, bytes } = client(gateway);
  const step = async (name: string, run: () => Promise<[boolean, string]>) => {
    try {
      const [ok, detail] = await run();
      check(name, ok, detail);
    } catch (error) {
      check(name, false, error instanceof Error ? error.message : String(error));
    }
  };
  const providers = async () => (await call<Snapshot>("GET", "/api/snapshot")).providers;
  // Engines are looked for once the gateway accepts requests.
  await until(async () => (await providers()).filter(status => status.provider !== "gemini").every((status) => status.installed && status.loggedIn !== null), 60_000);
  const status = async (provider: "claude" | "codex") => (await providers()).find((entry) => entry.provider === provider) as ProviderStatus;

  await step("한글 글꼴 공급자가 OS 설치 글꼴과 컬렉션 인덱스를 읽음", async () => {
    const catalog = JSON.parse(execFileSync(appLayout(app).native, ["--office-font-catalog"], { encoding: "utf8", timeout: 30_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true })) as { family: string; path: string; faceIndex: number; weight: number }[];
    const invalid = catalog.filter(face => !face.family || !/\.(ttf|otf|ttc|otc)$/i.test(face.path) || !Number.isInteger(face.faceIndex) || face.faceIndex < 0 || face.weight < 1);
    writeFileSync(join(process.env.WORKBENCH_SMOKE_EVIDENCE ?? dirname(work), "font-catalog.json"), JSON.stringify({ catalog, invalid }, null, 2));
    return [catalog.length > 0 && invalid.length === 0, `${process.platform}/${process.arch}: ${catalog.length} faces; invalid=${JSON.stringify(invalid.slice(0, 12))}`];
  });

  for (const provider of ["codex", "claude"] as const) {
    await step(`${provider}: 설치된 엔진을 찾음 (${expect[provider].origin})`, async () => {
      const found = await status(provider);
      const same = (a: string | null) => (process.platform === "win32" ? a?.toLowerCase() === expect[provider].path.toLowerCase() : a === expect[provider].path);
      return [found.installed && found.origin === expect[provider].origin && same(found.binary), `installed=${found.installed} origin=${found.origin} binary=${found.binary} version=${found.version}`];
    });
    await step(`${provider}: 로그인 상태를 엔진에게서 읽음`, async () => {
      const found = await status(provider);
      return [found.loggedIn === true && found.loginMethod === "subscription", `loggedIn=${found.loggedIn} method=${found.loginMethod} plan=${found.plan}`];
    });
  }

  await step("문서 도구: 한글·PDF 내부 엔진과 문서 도구가 앱에 들어 있음", async () => {
    const tools = (await call<Snapshot>("GET", "/api/snapshot")).tools;
    const rows = { kordoc: tools.kordoc, ieumoffice: tools.ieumoffice, pdf: tools.pdf, hwp: tools.hwp };
    const ok = Object.values(rows).every((tool) => tool?.available && tool.bundled === true);
    return [ok, Object.entries(rows).map(([name, tool]) => `${name}=${tool?.available}/${tool?.bundled} ${tool?.version ?? ""}`).join(" · ")];
  });

  await step("별도 HOP·PDFCraft 앱이 설치본에 없음", async () => {
    const unwanted = ["hop", "pdfcraft"].filter(name => existsSync(join(app, name)));
    return [unwanted.length === 0, unwanted.join(", ")];
  });

  await step("이음오피스 CLI 엔진만 포함하고 별도 Electron 앱·중복 편집기가 없음", async () => {
    const root = join(app, "ieumoffice");
    const unwanted = ["IeumOffice.app", "IeumOffice.exe", "ieumoffice", "resources/app.asar", "resources/modules"].filter(name => existsSync(join(root, name)));
    return [existsSync(join(root, "resources/cli/genoffice.cjs")) && unwanted.length === 0, unwanted.join(", ")];
  });

  await step("설치된 터미널 CLI 실행기는 bundled Node와 Workbench 앱을 찾음", async () => {
    const launcher = join(app, "ieumoffice/resources/cli", process.platform === "win32" ? "ieumoffice.cmd" : "ieumoffice");
    const options = { encoding: "utf8" as const, timeout: 30_000, env: { ...process.env, WORKBENCH_DATA_DIR: gateway.dataDir } };
    const windows = process.platform === "win32"
      ? spawnSync("cmd.exe", ["/d", "/s", "/c", `""${launcher}" --version"`], { ...options, windowsVerbatimArguments: true }) : null;
    if (windows && windows.status !== 0) throw windows.error ?? new Error(windows.stderr || `CLI exited ${windows.status}`);
    const version = (windows ? windows.stdout : execFileSync("/bin/sh", [launcher, "--version"], options)).trim();
    return [version === `ieumoffice ${bundle.ieumoffice.tag.slice(1)}`, version];
  });

  await step("AI 엔진·필수 문서 도구 상태와 컴파일된 웹 파일이 준비됨", async () => {
    const snapshot = await call<Snapshot>("GET", "/api/snapshot");
    // Claude Code and Codex come with the app (or the stand-ins here); Gemini is the person's own Antigravity CLI, installed later:
    // its status must be reported, found or not.
    const required = new Set(["claude", "codex"]);
    const missing = [...snapshot.providers.filter((entry) => required.has(entry.provider) && !entry.installed).map((entry) => entry.provider),
      ...(snapshot.providers.some((entry) => entry.provider === "gemini") ? [] : ["gemini status"]),
      ...(["kordoc", "ieumoffice", "hwp", "pdf"] as const).filter((name) => !snapshot.tools[name]?.available)];
    const assets = join(appLayout(app).web, "assets");
    const scripts = existsSync(assets) ? readdirSync(assets).filter((name) => name.endsWith(".js")) : [];
    // Optional apps can legitimately have an uninstalled label in the bundle. Check
    // the installed providers/tools themselves, not every possible UI state string.
    return [missing.length === 0 && scripts.length > 0, `missing=[${missing.join(", ")}] ui=${scripts.length} compiled scripts`];
  });

  await step("프로젝트 생성 전 공식 CLI 경로로 Gemini 모델 조회 (대역)", async () => {
    await call("POST", "/api/providers/gemini/settings", { googleOptIn: true });
    const statuses = await call<ProviderStatus[]>("POST", "/api/providers/refresh?provider=gemini&catalog=live", {});
    const status = statuses.find(s => s.provider === "gemini");
    return [status?.models.some(m => m.id === "standin-pro") === true && status.catalog?.source === "agy models", status?.catalog?.error ?? status?.catalog?.source ?? "목록 없음"];
  });

  mkdirSync(work, { recursive: true });
  const kordocForm = join(app, "skills", "hallym-kordoc", "core", "templates", "간이기안문_서식.hwpx");
  copyFileSync(join(fixtures, "hello.docx"), join(work, "hello.docx"));
  copyFileSync(join(fixtures, "cover.pptx"), join(work, "cover.pptx"));
  if (existsSync(kordocForm)) copyFileSync(kordocForm, join(work, "form.hwpx"));
  const created = await call<Work>("POST", "/api/works", { title: "첫 실행 확인", cwd: work });
  await step("설치본에서 새 대화에 모델·강도를 적용하고 대화 한 개만 삭제 (대역)", async () => {
    const statuses = await call<ProviderStatus[]>("POST", "/api/providers/refresh?provider=codex&catalog=live", {});
    const model = statuses.find(s => s.provider === "codex")?.models.find(m => m.id === "fake-model");
    if (!model) return [false, "새로고침에 테스트 모델이 없습니다."];
    await call("POST", "/api/providers/model-default", { provider: "codex", choice: { model: model.id, effort: "medium" } });
    const session = await call<Session>("POST", "/api/works/" + created.id + "/sessions", { provider: "codex", purpose: "모델 강도 확인" });
    await call("DELETE", "/api/sessions/" + session.id);
    const after = await call<Snapshot>("GET", "/api/snapshot");
    await call("POST", "/api/providers/model-default", { provider: "codex", choice: null });
    return [session.modelDefault?.model === model.id && session.modelDefault.effort === "medium" && !after.sessions.some(s => s.id === session.id) && after.works.some(w => w.id === created.id), model.label + " · medium"];
  });
  if (process.platform === "win32") await step("Windows 휴지통으로 선택한 HTML 파일 하나만 이동", async () => {
    const file = join(work, "recycle.html"), sibling = join(work, "recycle_files");
    mkdirSync(sibling);
    writeFileSync(join(sibling, "keep.txt"), "keep");
    writeFileSync(file, "<p>fixture</p>");
    const doc = await call<{ id: string }>("POST", "/api/works/" + created.id + "/artifacts", { path: file });
    await call("POST", "/api/artifacts/" + doc.id + "/remove", { action: "system-trash" });
    return [!existsSync(file) && existsSync(join(sibling, "keep.txt")), "HTML과 연결 폴더를 개별 처리"];
  });
  const open = (name: string) => call<{ id: string }>("POST", `/api/works/${created.id}/artifacts`, { path: join(work, name) });

  for (const [name, expected] of [
    ["hello.docx", "안녕하세요"],
    ["cover.pptx", "가을 특강"],
  ] as const) {
    await step(`이음오피스: ${name} 글 보기`, async () => {
      const artifact = await open(name);
      const view = await call<{ text: string }>("GET", `/api/artifacts/${artifact.id}/text`);
      return [view.text.includes(expected), view.text.replace(/\s+/g, " ").slice(0, 80)];
    });
    await step(`이음오피스: ${name} 쪽 그림`, async () => {
      const artifact = await open(name);
      const started = Date.now();
      const pages = await call<{ pages: { page: number; width: number; height: number }[] }>("GET", `/api/artifacts/${artifact.id}/office-pages`);
      const png = pages.pages.length ? await bytes(`/api/artifacts/${artifact.id}/office-page?page=1`) : Buffer.alloc(0);
      return [pages.pages.length > 0 && png.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])), `${pages.pages.length}쪽, ${pages.pages[0]?.width}×${pages.pages[0]?.height}, ${png.length} bytes, ${Date.now() - started} ms`];
    });
  }

  await step("PDFCraft: PDF 쪽 돌리기·지우기 → 새 파일", async () => {
    writeFileSync(join(work, "two.pdf"), minimalPdf());
    const artifact = await open("two.pdf");
    const edited = await call<{ id: string; name: string }>("POST", `/api/artifacts/${artifact.id}/pdf-edit`, { rotate: [{ pages: [1], degrees: 90 }], delete: [2] });
    const bytes = readFileSync(join(work, edited.name));
    return [bytes.subarray(0, 5).toString() === "%PDF-" && bytes.includes("/Rotate"), `${edited.name} ${bytes.length} bytes`];
  });

  await step("이음 한글: HWPX 글 보기와 쪽 미리보기", async () => {
    if (!existsSync(kordocForm)) return [false, `${kordocForm} 없음`];
    const artifact = await open("form.hwpx");
    const view = await call<{ text: string }>("GET", `/api/artifacts/${artifact.id}/text`);
    const pages = await call<{ pages: { svg: string }[] }>("GET", `/api/artifacts/${artifact.id}/pages`);
    return [view.text.includes("생산등록번호") && pages.pages.length > 0 && pages.pages[0]!.svg.includes("<svg"), `${view.text.split("\n")[0]} · ${pages.pages.length}쪽`];
  });

  for (const provider of ["codex", "claude"] as const) {
    await step(`${provider}: 찾은 엔진으로 요청에 답함`, async () => {
      const session = await call<Session>("POST", `/api/works/${created.id}/sessions`, { provider, purpose: "확인" });
      await call("POST", `/api/sessions/${session.id}/messages`, { requestId: `smoke-${provider}`, text: "안녕하세요" });
      let answer = "";
      const ok = await until(async () => {
        const items = (await call<{ items: TranscriptItem[] }>("GET", `/api/sessions/${session.id}/items`)).items;
        const reply = items.find((item) => item.kind === "assistant");
        answer = reply?.kind === "assistant" ? reply.text : "";
        return items.some((item) => item.kind === "turnEnd");
      }, 60_000);
      return [ok && answer.length > 0, answer.replace(/\s+/g, " ").slice(0, 60)];
    });
  }

  await checkFastFindInstalled(gateway, app, work, created.id, check);
  // The upgrade driver imports this module without installing npm dependencies.
  // Load the browser acceptance helper only when these first-run checks execute.
  const { checkLightpandaInstalled } = await import("./lightpanda-installed.ts");
  await checkLightpandaInstalled(gateway, app, created.id, check);

  await step("기본 한글 스킬·ieumoffice 실행", async () => {
    const bin = join(gateway.dataDir, "bin");
    const run = (name: string, args: string[]) =>
      process.platform === "win32"
        ? execFileSync(join(bin, `${name}.cmd`), args, { encoding: "utf8", shell: true, timeout: 60_000 })
        : execFileSync("/bin/sh", [join(bin, name), ...args], { encoding: "utf8", timeout: 60_000 });
    const version = run("ieumoffice", ["--version"]).trim();
    const request = join(work, "kordoc-capabilities.json");
    writeFileSync(request, JSON.stringify({ schemaVersion: 1, mode: "capabilities" }));
    const capabilities = JSON.parse(run("hallym-kordoc", [request])) as { status?: string };
    return [/\d+\.\d+/.test(version) && capabilities.status !== "failed" && !existsSync(join(app, "kordoc")), `ieumoffice ${version} · hallym-kordoc ${capabilities.status}`];
  });
}

async function main() {
  const app = resolve(process.argv[2] ?? "");
  const outDir = resolve(process.argv[3] ?? join(tmpdir(), "wb-setup-smoke"));
  if (!existsSync(join(app, "host", "host.mjs"))) throw new Error(`No app at ${app} (host/host.mjs)`);
  mkdirSync(outDir, { recursive: true });
  process.env.WORKBENCH_SMOKE_EVIDENCE = outDir;
  const fileBytes = (path: string): number => {
    const entry = lstatSync(path);
    return entry.isDirectory() ? readdirSync(path).reduce((sum, name) => sum + fileBytes(join(path, name)), 0) : entry.size;
  };
  writeFileSync(join(outDir, "installed-size.json"), JSON.stringify({ platform: process.platform, arch: process.arch,
    installedFileBytes: fileBytes(process.platform === "darwin" ? resolve(app, "..") : app),
    ieumCliResourceBytes: fileBytes(join(app, "ieumoffice")), unit: "bytes (file sizes, not filesystem allocation)" }, null, 2));
  const root = mkdtempSync(join(tmpdir(), "wb-smoke-"));
  const results: Result[] = [];
  const check = (step: string, ok: boolean, detail = "") => {
    results.push({ step, ok, detail });
    console.log(`${ok ? "PASS" : "FAIL"} ${step}${detail ? ` — ${detail}` : ""}`);
  };
  const standIns = installStandIns(root);
  let gateway: Gateway | null = null;
  try {
    gateway = await startGateway(app, { ...standIns.env, WORKBENCH_CLI_TRACE_DIR: join(outDir, "native-export") }, join(root, "data"));
    await apiChecks(gateway, app, standIns.expect, join(root, "work"), check);
    if (process.env.WORKBENCH_TEST_IEUM_INSTALL === "1") {
      if (!process.env.CI || !process.env.RUNNER_TEMP || !["win32", "darwin"].includes(process.platform)) throw new Error("Standalone install acceptance is only enabled on disposable Windows/macOS CI runners");
      // Use the runner's actual OS app registration, not the engine fixture's APPDATA.
      await gateway.stop(); gateway = null;
      const { checkIeumSetup } = await import("./ieum-setup-check.ts");
      await checkIeumSetup(app, outDir, check);
    }
  } finally {
    await gateway?.stop();
    for (const link of standIns.cleanup) rmSync(link, { force: true });
    writeFileSync(join(outDir, "setup-smoke.json"), JSON.stringify(results, null, 2));
  }
  const passed = results.filter((entry) => entry.ok).length;
  console.log(`\n${passed}/${results.length} passed`);
  process.exit(passed === results.length ? 0 : 1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
