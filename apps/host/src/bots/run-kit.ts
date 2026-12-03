import type { CommandReceipt, RequestActor, TranscriptItem } from "@workbench/contracts";
import { HttpError } from "../errors.ts";
import { approved, personProject, rig, type Fault, type Rig } from "./provision-kit.ts";
import { RunService, type RunHooks, type RunNotes, type RunOptions } from "./run-service.ts";

// A real gateway's records for run tests (0.5.7 B5–B7), on top of the provisioning rig: the state database, the session
// manager, the project layer, the provisioning service with `startRun` wired to a RunService. The engine is played by
// the test: a request "sent" by `submit` writes its user item (the turn starts) unless the test says it is queued, lost
// or refused; `end(...)` writes the turn's end. `restart()` is the gateway dying and starting on the same folder.

export type SubmitMode = "turn" | "queued" | "lost" | "refuse";

export type Sent = { sessionId: string; commandId: string; text: string; actor: RequestActor };

export function runRig(dir: string, options: { fault?: Fault; hooks?: RunHooks; notes?: (base: RunNotes) => RunNotes; clock?: { now: number }; /** 0.5.8 53a: more service options (documents, kept files). */ run?: Partial<RunOptions> } = {}) {
  const r = rig(dir, { fault: options.fault ?? null });
  const sent: Sent[] = [];
  const mode: { next: SubmitMode } = { next: "turn" };
  const clock = options.clock ?? { now: Date.now() };
  const base: RunNotes = { read: (work) => r.projects.note(work, true), write: (workId, summary, span, revision) => r.projects.writePlanSpan(workId, summary, span, revision) };
  const runs = new RunService({
    runs: r.store.bots.runs,
    team: (id) => r.store.bots.provisions.team(id),
    sessions: () => r.manager.view.sessions,
    works: () => r.manager.view.works,
    items: (id) => r.manager.items(id).items,
    submit: async (input, actor) => {
      sent.push({ ...input, actor });
      const at = clock.now;
      const receipt: CommandReceipt = { commandId: input.commandId, targetRunId: `${input.sessionId}/${input.commandId}`, sessionId: input.sessionId, payloadHash: "h", status: "completed", resultRef: null, detail: "요청을 전달했습니다.", createdAt: at, updatedAt: at };
      switch (mode.next) {
        case "lost": throw new HttpError(500, "lost", "응답을 받지 못했습니다.");
        case "refuse": throw new HttpError(409, "member_released", "이 대화는 자동 요청을 받지 않습니다.");
        case "queued": return { ...receipt, detail: "다음 요청으로 대기합니다." };
        default:
          r.manager.sink.upsertItem(input.sessionId, { kind: "user", id: `user:${input.commandId}`, text: input.text, at, actor } as TranscriptItem);
          return receipt;
      }
    },
    upsertItem: (sessionId, item) => r.manager.sink.upsertItem(sessionId, item),
    subscribe: (listener) => r.bus.subscribe(listener),
    publish: (event) => r.bus.publish(event),
    notes: options.notes ? options.notes(base) : base,
    scrub: (text) => text,
    hooks: options.hooks,
    now: () => clock.now,
    retryMs: 20,
    tickMs: 0,
    ...options.run,
  });
  r.provisions.hooks.startRun = (team, revision) => runs.startRun(team, revision);
  const settle = async () => {
    for (let round = 0; round < 5; round += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      await runs.settled();
    }
  };
  /** The turn of `requestId` ends (the engine's turnEnd, stamped with its request). */
  const end = async (sessionId: string, requestId: string, status: "completed" | "failed" | "interrupted" = "completed", cause: "stop" | "crash" | "restart" | null = null) => {
    r.manager.sink.upsertItem(sessionId, { kind: "turnEnd", id: `end:${requestId}:${clock.now}`, status, durationMs: 1, at: clock.now, requestId, cause } as TranscriptItem);
    await settle();
  };
  const stop = async () => { runs.close(); await r.stop(); };
  return { ...r, runs, sent, mode, clock, settle, end, stopAll: stop };
}
export type RunRig = ReturnType<typeof runRig>;

/** An existing project (a note the person wrote) and an approved plan for a team in it, provisioned: the run is going. */
export async function startedRun(t: RunRig, over: Record<string, unknown> = {}) {
  const project = personProject(t as unknown as Rig);
  const p = approved(t as unknown as Rig, { workId: project.work.id, over });
  const operation = await t.provisions.start(p.id);
  await t.settle();
  const run = t.runs.run(operation.runId!);
  const team = t.store.bots.provisions.team(run.teamId)!;
  const member = (name: string) => team.members.find((entry) => entry.name === name)!.sessionId!;
  return { project, p, operation, run, team, member, cwd: project.work.cwd };
}
