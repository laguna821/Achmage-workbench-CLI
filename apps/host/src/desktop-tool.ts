import { chmodSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DesktopAction, Session } from "@workbench/contracts";
import type { BrowserEngineHooks } from "./browse.ts";
import { launcherSource, cmdLauncherSource } from "./browse-wrapper.ts";
import { findSessionName, findWrapperSource, isPlainFindCommand } from "./find-tool.ts";
import { DESKTOP_WAITING, type DesktopService } from "./desktop-adapter.ts";
import type { EventBus } from "./bus.ts";
import { HttpError } from "./errors.ts";
import { readSpoolRequest, SpoolFolders, writeSpoolAnswer } from "./spool-folders.ts";

const USAGE = `workbench-desktop snapshot
workbench-desktop screenshot
workbench-desktop act '<JSON DesktopAction>'
workbench-desktop reconcile <commandId>
Only the app window selected by the person in Workbench is available; while none is selected for this conversation, a command answers status waiting_for_window and a window-picker card appears in the conversation for the person. snapshot returns observationId (id), snapshotId and qualified refs. act JSON: {commandId: unique ID (8-100 letters/digits/_/-), observationId, action, ref, value?}. Actions: click, double-click, right-click, type, set-value, clear, focus, select, toggle, check, uncheck, expand, collapse, scroll, press. press uses value as key combination; other actions require a ref from the current observation. After any action, get a new snapshot. An unknown outcome must be reconciled, never blindly retried. Reusing commandId returns the saved receipt without performing it again. A delivered action does not prove the app saved a file.`;

/** Reuses the existing sandbox-compatible Workbench file transport, without exposing owner tokens. */
export class DesktopTool {
  private readonly root: string;
  private readonly bin: string;
  private readonly threads = new Map<string, string>();
  /** Only the folders of live conversations whose engine was handed the tool (A9). */
  private readonly folders: SpoolFolders;
  private readonly unsubscribe: () => void;
  private readonly service: DesktopService;
  constructor(dataDir: string, service: DesktopService, sessions: ReadonlyMap<string, Session>, bus: EventBus, options: { pollMs?: number } = {}) {
    this.service = service; this.root = join(dataDir, "desktop", "tool"); this.bin = join(this.root, "bin");
    mkdirSync(this.bin, { recursive: true, mode: 0o700 }); mkdirSync(join(this.root, "spool"), { recursive: true, mode: 0o700 });
    const script = join(this.bin, "workbench-desktop.mjs");
    writeFileSync(script, findWrapperSource(this.root, USAGE).replaceAll("workbench-find", "workbench-desktop").replaceAll("WORKBENCH_FIND_SESSION", "WORKBENCH_DESKTOP_SESSION"));
    writeFileSync(join(this.bin, "workbench-desktop"), launcherSource(process.execPath, script), { mode: 0o755 }); chmodSync(join(this.bin, "workbench-desktop"), 0o755);
    writeFileSync(join(this.bin, "workbench-desktop.cmd"), cmdLauncherSource(process.execPath, script));
    this.folders = new SpoolFolders(join(this.root, "spool"), { request: /^[a-z0-9-]+\.req\.json$/, take: (sessionId, dir, file) => void this.take(sessionId, dir, file), pollMs: options.pollMs });
    for (const session of sessions.values()) this.changed(session);
    this.unsubscribe = bus.subscribe(event => { if (event.type === "session.upserted") this.changed(event.session); });
  }
  private changed(session: Session) {
    const name = findSessionName(session.id);
    if (session.provider === "codex" && session.nativeSessionId && this.threads.get(session.nativeSessionId) !== name) {
      this.threads.set(session.nativeSessionId, name);
      writeFileSync(join(this.root, "threads.json.tmp"), JSON.stringify(Object.fromEntries(this.threads)));
      renameSync(join(this.root, "threads.json.tmp"), join(this.root, "threads.json"));
    }
    if (session.archivedAt) { this.service.release(session.id); this.folders.close(name); }
  }
  private spool(session: Session) { this.changed(session); return this.folders.open(findSessionName(session.id), session.id); }
  /** For tests: the spool folders looked at. */
  get watched() { return this.folders.names; }
  /** For tests: as if the watchers had missed their events. */
  dropWatchersForTest() { this.folders.dropWatchers(); }
  private async take(sessionId: string, dir: string, file: string) {
    // A regular file only, never blocking (a FIFO, a link to /dev/zero): spool-folders.ts.
    const request = readSpoolRequest(join(dir, file), 100_000) as { id: string; args: string[] } | null;
    if (!request || typeof request !== "object" || file !== `${request.id}.req.json` || !Array.isArray(request.args) || request.args.some(arg => typeof arg !== "string")) return;
    let result: { code: number; stdout: string; stderr: string };
    try {
      const [command, payload] = request.args; let response: unknown;
      if (command === "snapshot" && request.args.length === 1) response = await this.service.observe(sessionId);
      else if (command === "screenshot" && request.args.length === 1) response = await this.service.screenshot(sessionId);
      else if (command === "act" && request.args.length === 2) response = await this.service.act(sessionId, JSON.parse(payload!) as DesktopAction);
      else if (command === "reconcile" && request.args.length === 2) response = await this.service.reconcile(sessionId, payload!);
      else throw new Error(USAGE);
      result = { code: 0, stdout: JSON.stringify(response) + "\n", stderr: "" };
    } catch (error) {
      // 0.6.2 E2: no window chosen for this conversation yet: a card asks the person in the conversation, and the engine
      // hears that it waits for them (not a failure). A window is never picked for the person.
      if (error instanceof HttpError && error.code === "desktop_target") {
        try {
          const card = this.service.askForWindow(sessionId);
          result = { code: 0, stdout: JSON.stringify({ status: "waiting_for_window", card: card.id, message: DESKTOP_WAITING }) + "\n", stderr: "" };
        } catch (asked) { result = { code: 1, stdout: "", stderr: `${asked instanceof Error ? asked.message : String(asked)}\n` }; }
      } else result = { code: 1, stdout: "", stderr: `${error instanceof Error ? error.message : String(error)}\n` };
    }
    writeSpoolAnswer(dir, request.id, result);
  }
  hooks(base: BrowserEngineHooks): BrowserEngineHooks {
    return { ...base, pathDirs: () => [...base.pathDirs(), this.bin],
      sessionEnv: session => { this.spool(session); return { ...base.sessionEnv(session), WORKBENCH_DESKTOP_SESSION: findSessionName(session.id) }; },
      writableRoots: session => [...base.writableRoots(session), this.spool(session)],
      // The server still requires a current human-selected target and exact observation for every action.
      allowsCommand: (id, command) => base.allowsCommand(id, command) || isPlainFindCommand(command.replaceAll("workbench-desktop", "workbench-find")) && command.includes("workbench-desktop"),
      extraInstructions: session => [base.extraInstructions?.(session), `External app interaction uses workbench-desktop. If no app window is connected to this conversation yet, workbench-desktop shows a window-picker card in the conversation and answers status "waiting_for_window": ask the person to pick the window on that card and end your turn; Workbench continues the conversation once they pick. Never pick a window yourself or bypass that selection with a raw desktop executable. ${USAGE}`].filter(Boolean).join("\n\n") };
  }
  close() { this.folders.stop(); this.unsubscribe(); }
}
