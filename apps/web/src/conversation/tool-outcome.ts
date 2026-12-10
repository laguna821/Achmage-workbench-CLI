import type { TranscriptItem } from "@workbench/contracts";
import { bare } from "./peer-line.ts";

// Honest failure marks (0.6.2 A4). A step the engine reports as failed is not always a failure: a search that
// found nothing ends with exit code 1 and prints nothing (`rg`, `grep`), and Workbench's own tools answer
// "this step waits" by refusing ("workbench-team: 이 단계는 지금 기다리는 중입니다…"). Those are drawn as quiet
// outcomes with their own word; a real failure says its exit code. Display only: the stored status stays
// `failed` (teams, policies and counters read it as it is).

type ToolItem = Extract<TranscriptItem, { kind: "tool" }>;

/** What a failed step is shown as. `code`: the exit code, when the engine told it. */
export type FailureLook = { kind: "failed" | "empty" | "waiting"; word: string; code: number | null };

/** Claude Code ends a failed command's output with this line (its Bash tool, "Exit code 2"). */
const EXIT_LINE = /^(?:Error: )?Exit code (-?\d+)\s*$/gm;

/** A command's exit code: the item's own (Codex), else the last "Exit code N" line of its output (Claude Code). */
export function exitCodeOf(item: ToolItem): number | null {
  if (typeof item.exitCode === "number") return item.exitCode;
  if (item.tool !== "command" || !item.output) return null;
  const found = [...item.output.matchAll(EXIT_LINE)].at(-1);
  return found ? Number(found[1]) : null;
}

/** Programs whose exit code 1 means "no match" (Claude Code reads them the same way). */
const SEARCHES = new Set(["rg", "grep", "egrep", "fgrep", "zgrep", "ag", "ack"]);

/** The line's last command (its exit code is the line's) is a search: `rg …`, `cd x && grep …`, `git grep …`. */
export function searchCommand(command: string): boolean {
  // Quoted parts cannot split the line (`rg "a|b"`); a name=value before the program is its environment.
  const line = bare(command).replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, "''");
  const words = (line.split(/&&|\|\||[;|\n]/).at(-1) ?? "").trim().split(/\s+/).filter((word) => word && !/^[A-Za-z_]\w*=/.test(word));
  const program = words[0]?.split("/").at(-1) ?? "";
  if (SEARCHES.has(program)) return true;
  if (program !== "git") return false;
  for (let index = 1; index < words.length; index += 1) {
    const word = words[index]!;
    if (word === "-C" || word === "-c") index += 1;
    else if (!word.startsWith("-")) return word === "grep";
  }
  return false;
}

/** Workbench's own tool said the step waits (a person's answer, a reply, a tool repair): it refused only for now. */
function waitingAnswer(item: ToolItem): boolean {
  const first = (item.output ?? "").trimStart().split("\n", 1)[0] ?? "";
  const said = /^(workbench-[a-z-]+): (.+)$/.exec(first);
  return Boolean(said && item.title.includes(said[1]!) && /기다리는 중입니다|대기 중입니다|기다립니다/.test(said[2]!));
}

/** Nothing printed (Claude Code's closing "Exit code N" line aside). */
const printedNothing = (output: string | null) => !(output ?? "").replace(EXIT_LINE, "").trim();

/** How a step the engine reports as failed is drawn; null for any other status. */
export function failureLook(item: ToolItem): FailureLook | null {
  if (item.status !== "failed") return null;
  const code = exitCodeOf(item);
  if (waitingAnswer(item)) return { kind: "waiting", word: "기다리는 중", code };
  // Exit code 1 (or none told, on items from before 0.6.2) with nothing printed: the search found nothing.
  if (item.tool === "command" && (code === 1 || code === null) && printedNothing(item.output) && searchCommand(item.title)) return { kind: "empty", word: "결과 없음", code };
  return { kind: "failed", word: code !== null && code !== 0 ? `실패 · 종료 코드 ${code}` : "실패", code };
}

/** A failed step that is a real failure (the ones a folded "실행 상세" lists as problems). */
export const reallyFailed = (item: ToolItem) => failureLook(item)?.kind === "failed";
