import type { ItemStatus, PlanStep, TranscriptItem } from "@workbench/contracts";
import type { ThreadItem } from "./generated/v2/ThreadItem.ts";
import type { TurnPlanStep } from "./generated/v2/TurnPlanStep.ts";
import { isAbsolute, resolve } from "node:path";

const MAX_OUTPUT = 20_000;

function clip(text: string | null | undefined, max = MAX_OUTPUT): string | null {
  if (!text) {
    return null;
  }
  return text.length > max ? `${text.slice(0, max)}\n…` : text;
}

/**
 * What an MCP call answered: the text of its content (else its structured content), and the error it ended with.
 * Kept for completed and failed calls alike: a failed call's reason ("Unknown … fields", "… is not enabled") is
 * in its answer (`isError`) or in `error` (0.6.2 A3: it used to show only "실패").
 */
function mcpText(item: Extract<ThreadItem, { type: "mcpToolCall" }>): string | null {
  const texts = (item.result?.content ?? []).flatMap((part) => {
    const block = (part ?? {}) as { type?: unknown; text?: unknown };
    return block.type === "text" && typeof block.text === "string" && block.text.trim() ? [block.text] : [];
  });
  if (!texts.length && item.result?.structuredContent != null) texts.push(JSON.stringify(item.result.structuredContent));
  if (item.error?.message?.trim()) texts.push(item.error.message);
  return clip(texts.join("\n\n"));
}

function toItemStatus(status: string): ItemStatus {
  switch (status) {
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "declined":
      return "declined";
    default:
      return "running";
  }
}

/** Convert a Codex thread item to the UI transcript shape. Returns null for items the UI does not show. */
export function mapThreadItem(item: ThreadItem, at: number, inProgress: boolean): TranscriptItem | null {
  switch (item.type) {
    case "agentMessage":
      return { kind: "assistant", id: item.id, text: item.text, streaming: inProgress, at };
    case "plan":
      return { kind: "assistant", id: item.id, text: item.text, streaming: inProgress, at };
    case "reasoning": {
      const text = (item.summary.length ? item.summary : item.content).join("\n\n");
      return { kind: "reasoning", id: item.id, text, at };
    }
    case "commandExecution": {
      let status = toItemStatus(item.status);
      if (status === "completed" && item.exitCode !== null && item.exitCode !== 0) {
        status = "failed";
      }
      // Files the command reads, as Codex parsed it (`cat`, `sed -n`, `head`…), made absolute.
      const reads = (item.commandActions ?? []).flatMap((action) => (action.type === "read" && action.path ? [isAbsolute(String(action.path)) ? String(action.path) : resolve(String(item.cwd ?? "/"), String(action.path))] : []));
      return {
        kind: "tool",
        id: item.id,
        tool: "command",
        title: item.command,
        detail: item.cwd ? String(item.cwd) : null,
        output: clip(item.aggregatedOutput),
        status,
        at,
        ...(reads.length ? { reads } : {}),
        ...(typeof item.exitCode === "number" ? { exitCode: item.exitCode } : {}),
      };
    }
    case "fileChange": {
      const paths = item.changes.map((change) => change.path);
      return {
        kind: "tool",
        id: item.id,
        tool: "fileChange",
        title: paths.length === 1 ? paths[0] : `파일 ${paths.length}개 변경`,
        detail: paths.join("\n"),
        output: clip(item.changes.map((change) => change.diff).join("\n")),
        status: toItemStatus(item.status),
        at,
        paths,
      };
    }
    case "mcpToolCall":
      return {
        kind: "tool",
        id: item.id,
        tool: "mcp",
        title: `${item.server} · ${item.tool}`,
        detail: clip(JSON.stringify(item.arguments), 2_000),
        output: mcpText(item),
        status: toItemStatus(item.status),
        at,
      };
    case "webSearch":
      return {
        kind: "tool",
        id: item.id,
        tool: "web",
        title: "웹 검색",
        detail: null,
        output: null,
        status: inProgress ? "running" : "completed",
        at,
      };
    case "collabAgentToolCall": {
      const states = item.agentsStates;
      return { kind: "tool", id: item.id, tool: "agent", title: item.tool === "spawnAgent" ? "하위 에이전트 시작" : "하위 에이전트 작업",
        detail: clip(item.prompt, 2_000), output: clip(Object.values(states).map(state => state?.message).filter(Boolean).join("\n")),
        status: item.status === "interrupted" ? "declined" : toItemStatus(item.status), at,
        agent: { parentNativeSessionId: item.senderThreadId, operation: item.tool,
          children: [...new Set([...item.receiverThreadIds, ...Object.keys(states)])].map(nativeSessionId => {
            const status = states[nativeSessionId]?.status;
            return { nativeSessionId, state: status === "completed" ? "completed" : status === "errored" ? "failed" : status === "shutdown" ? "cancelled"
              : status === "interrupted" ? "interrupted" : status === "pendingInit" ? "queued" : status === "running" ? "running" : "outcome_unknown",
              result: states[nativeSessionId]?.message ?? null };
          }) },
      };
    }
    case "subAgentActivity":
      return { kind: "tool", id: item.id, tool: "agent", title: item.agentPath || "하위 에이전트", detail: null, output: null,
        status: item.kind === "completed" ? "completed" : item.kind === "interrupted" ? "declined" : "running", at,
        agent: { operation: item.kind, children: [{ nativeSessionId: item.agentThreadId,
          state: item.kind === "completed" ? "completed" : item.kind === "interrupted" ? "interrupted" : "running", title: item.agentPath }] } };
    case "contextCompaction":
      return { kind: "notice", id: item.id, level: "info", text: "대화가 길어 앞부분을 압축했습니다.", at };
    case "imageView":
      // Codex looked at a picture (its image viewer); the adapter adds the picture itself.
      return {
        kind: "tool",
        id: item.id,
        tool: "other",
        title: `그림 보기 · ${String(item.path).split(/[\\/]/).pop()}`,
        detail: String(item.path),
        output: null,
        status: "completed",
        at,
      };
    default:
      return null;
  }
}

export function mapPlanSteps(steps: TurnPlanStep[]): PlanStep[] {
  return steps.map((step) => ({ text: step.step, status: step.status }));
}
