import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { CARD_CHANGED, CARD_PLACE_LABEL, type Artifact, type CardPlace, type JournalEntry, type OpenedFact, type RunResults, type WorkbenchEvent, type WorkflowRun } from "@workbench/contracts";
import { HttpError } from "../errors.ts";
import { readBody, sendJson } from "../http.ts";
import { placeOf } from "./card-http.ts";
import { journalText } from "./journal-text.ts";
import type { LedgerExtraItem } from "./ledger-count.ts";
import { runResults } from "./result-facts.ts";
import { resultKey, type ResultStore } from "./result-store.ts";
import type { RunStore } from "./run-store.ts";

// The result where it will be used (0.5.8 unit 53c, C2): the four facts of every result of a run, the person's opening of
// a revision (recorded by the gateway from the route a tab or a saved copy came through — never asked, never a button),
// and 「이 결과로 넘긴다」 for the final results of a run whose 쓰임 is 남에게 넘김 · 바깥으로 (bound to the card shown).
//
//   GET  /api/bots/runs/:id/results                 → RunResults
//   POST /api/bots/runs/:id/results/hand-over       { path, revision (the card's) } → RunResults (409 CARD_CHANGED when stale)

export type ResultOptions = {
  store: ResultStore;
  runs: RunStore;
  /** The documents of the gateway (the run's results are documents of the project). */
  documents: () => readonly Artifact[];
  root: (workId: string) => string | null;
  /** The journal's projection into the project note (RunService.project). */
  project: (workId: string) => void;
  publish: (event: WorkbenchEvent) => void;
  now?: () => number;
};

export class ResultService {
  private readonly options: ResultOptions;
  constructor(options: ResultOptions) { this.options = options; }
  private now() { return this.options.now?.() ?? Date.now(); }

  private run(id: string): WorkflowRun {
    const run = this.options.runs.run(id);
    if (!run) throw new HttpError(404, "run_missing", "일감을 찾지 못했습니다.");
    return run;
  }

  private documentAt(workId: string, path: string) {
    const root = this.options.root(workId);
    const found = this.options.documents().find((artifact) => artifact.workId === workId && !artifact.removed && (artifact.path === path || (root !== null && artifact.path === `${root.replace(/[\\/]+$/, "")}/${path}`)));
    return found ? { artifactId: found.id, name: found.name, revision: found.revision } : null;
  }

  results(runId: string): RunResults {
    const run = this.run(runId);
    const view = runResults(run, {
      opened: (artifactId, revision) => this.options.store.opened(artifactId, revision),
      openings: (artifactId) => this.options.store.openings(artifactId),
      handed: (id, path, revision) => this.options.store.handed(id, path, revision),
      documentAt: (workId, path) => this.documentAt(workId, path),
    });
    if (this.options.store.audienceHeld(runId)) view.deliveryHeld = true;
    const files = new Map(this.options.store.files(runId).map(file => [file.key, file.pdf]));
    for (const result of view.results) {
      const pdf = result.sha256 && files.get(resultKey(runId, { ...result, sha256: result.sha256 }));
      if (pdf) result.mobilePdf = pdf;
    }
    return view;
  }

  /**
   * A person opened this revision of a document (a tab registered its view) or saved a copy of it — recorded the first
   * time, once per revision. Called by the gateway's own document routes (http.ts), never by a route an engine can name.
   */
  opened(artifactId: string, revision: number, place: CardPlace, how: OpenedFact["how"]): boolean {
    if (!Number.isSafeInteger(revision) || revision < 1) return false;
    const first = this.options.store.open({ artifactId, revision, at: this.now(), place, how });
    if (!first) return false;
    // The runs that show this document as a result hear of it (their cards and facts are made again).
    for (const run of this.options.runs.runs()) {
      if (!run.steps.some((step) => step.outputs.some((output) => output.artifactId === artifactId))) continue;
      this.options.publish({ type: "bots.changed", proposalId: run.proposalId, workId: run.workId, teamId: run.teamId, runId: run.id });
    }
    return true;
  }

  /** 「이 결과로 넘긴다」 — bound to the card the person saw; the place is the route's. */
  handOver(place: CardPlace, runId: string, input: { path?: unknown; revision?: unknown }): RunResults {
    const run = this.run(runId);
    if (run.use !== "handed") throw new HttpError(409, "not_handed", "이 일감의 쓰임은 남에게 넘김 · 바깥으로가 아니라서 넘긴다는 표시를 따로 받지 않습니다.");
    if (typeof input.path !== "string" || typeof input.revision !== "string") throw new HttpError(400, "hand_over_input", "path 와 revision(보인 카드의 판)이 필요합니다.");
    const result = this.results(runId).results.find((entry) => entry.path === input.path && entry.handOver);
    if (!result || !result.handOver) throw new HttpError(404, "result_missing", "넘길 결과를 찾지 못했습니다(마지막 결과만 넘긴다고 표시할 수 있습니다).");
    if (result.handOver.marked) return this.results(runId);
    if (result.handOver.revision !== input.revision) throw new HttpError(409, "card_changed", CARD_CHANGED);
    const at = this.now();
    const { again } = this.options.store.hand({ runId, stepId: result.stepId, path: result.path, artifactId: result.artifactId, revision: result.revision, sha256: result.sha256, at, place });
    if (!again) {
      const text = journalText({ kind: "handed", seq: result.seq, role: result.role, name: result.name, revision: result.revision });
      const entry: JournalEntry = { id: randomUUID(), workId: run.workId, runId: run.id, stepId: result.stepId, ...text, decision: `${text.decision} · ${CARD_PLACE_LABEL[place]}에서 정함`,
        actor: { kind: "person" }, evidence: result.artifactId ? [{ kind: "document", artifactId: result.artifactId, revision: result.revision }] : [], at };
      const { added } = this.options.runs.addEntry(entry, `handed:${run.id}:${result.path}:${result.revision ?? "-"}`);
      if (added) this.options.project(run.workId);
      this.options.publish({ type: "bots.changed", proposalId: run.proposalId, workId: run.workId, teamId: run.teamId, runId: run.id, ledger: true });
    }
    return this.results(runId);
  }

  /** The ledger's source (51e `extraSources`): each mark is one decided card — the judgement "이 결과를 내 이름으로 넘겨도 되는지". */
  ledgerSource = (run: WorkflowRun): LedgerExtraItem[] => this.options.store.marks(run.id).map((mark) => {
    const step = run.steps.find((entry) => entry.id === mark.stepId);
    return { unit: "decided_card" as const, label: `결과 넘김 표시: 「${mark.path.split("/").at(-1)}」${mark.revision !== null ? ` ${mark.revision}판` : ""}`, at: mark.at, place: mark.place, stepSeq: step?.seq ?? null };
  });
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const body = await readBody(req, 16_000);
  if (!body.length) return {};
  try {
    const parsed = JSON.parse(body.toString("utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch { throw new HttpError(400, "invalid_json", "JSON 형식이 아닙니다."); }
}

/** The results' routes; false when the path is not one of them. */
export async function handleResults(results: ResultService, req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  if (!url.pathname.startsWith("/api/bots/runs/")) return false;
  const parts = url.pathname.replace(/^\/api\/bots\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  const method = req.method ?? "GET";
  if (parts[0] !== "runs" || parts[2] !== "results") return false;
  if (parts.length === 3 && method === "GET") return (sendJson(res, 200, results.results(parts[1]!)), true);
  if (parts.length === 4 && parts[3] === "hand-over" && method === "POST") return (sendJson(res, 200, results.handOver(placeOf(req), parts[1]!, await readJson(req))), true);
  return false;
}
