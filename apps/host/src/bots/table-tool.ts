import type { BotCommand } from "./tool.ts";
import { TABLE_LINES } from "./table-text.ts";

// The 원탁 side of `workbench-bot` (0.5.8 54a). A seat's conversation is of the kind `table` only (tool.ts `botKinds`):
// it has `remember` (a memory candidate; the person decides) and THIS command, which always refuses in one line. There
// is no way for an engine to call another seat, pass a turn, add a turn, read the room, write the conclusion or send
// anything out of the room: the person's acts are routes and messenger presses the gateway writes the authority of.
// The MCP form maps any `table_*` tool to this command (the same one line).

export const TABLE_USAGE = "원탁에서는 workbench-bot remember --text \"<한 줄>\" 만 씁니다(기억 후보 · 사람이 정함).";

export function tableCommands(): Record<string, BotCommand> {
  return {
    table: {
      usage: "workbench-bot table …", input: false, kinds: ["table"], notHere: "이 명령은 원탁의 자리에서만 답합니다.",
      run: () => ({ code: 1, stdout: "", stderr: `workbench-bot: ${TABLE_LINES.toolRefused}\n${TABLE_USAGE}\n` }),
    },
  };
}
