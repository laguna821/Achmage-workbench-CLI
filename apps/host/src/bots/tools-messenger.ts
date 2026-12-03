import { CARD_CHANGED, messengerMay, type ChannelKind, type MessengerCommand } from "@workbench/contracts";
import type { ChannelExtension, ChannelReach } from "../channels/core.ts";
import type { MobileStore } from "../channels/cardmsg-store.ts";
import type { Binding, ButtonRow } from "../channels/store.ts";
import type { ChannelAdapter, Inbound } from "../channels/types.ts";
import type { AmendService } from "./amend-service.ts";
import type { BotStore } from "./store.ts";

type Line = Extract<Inbound, { type: "message" }>;
type Reply = (text: string, part?: string) => Promise<unknown>;

export class ToolsMessenger implements ChannelExtension {
  private reach: ChannelReach | null = null;
  private readonly amend: AmendService;
  private readonly bots: BotStore;
  private readonly store: MobileStore;
  private readonly level: (kind: ChannelKind) => MessengerCommand;

  constructor(amend: AmendService, bots: BotStore, store: MobileStore, level: (kind: ChannelKind) => MessengerCommand) {
    this.amend = amend;
    this.bots = bots;
    this.store = store;
    this.level = level;
  }

  attach(reach: ChannelReach) { this.reach = reach; }

  private team(binding: Binding, event: Line) {
    const chatId = event.chat.chatId;
    const origin = this.store.originAt(binding.id, chatId, event.thread, event.replyTo);
    const place = event.thread ? this.store.placeByRef(binding.id, event.thread, chatId) : null;
    const card = event.replyTo ? this.store.byMessage(binding.id, event.replyTo, event.chat.chatId) : null;
    const key = place?.key ?? this.store.channelPlace(chatId)?.key;
    const workId = origin?.workId ?? (card?.chatId === chatId ? card.card.workId : null)
      ?? (key?.startsWith("project:") ? key.slice(8) : key?.startsWith("run:") ? this.bots.runs.run(key.slice(4))?.workId : null);
    const teams = this.bots.provisions.teams(workId ?? null).filter((team) => team.state === "active");
    return teams.length === 1 ? teams[0] : null;
  }

  async message(_adapter: ChannelAdapter, binding: Binding, event: Line, reply: Reply): Promise<boolean> {
    const line = event.text.trim();
    const selection = /^도구 다시\s+([\d,\s]+)$/u.exec(line);
    if (line !== "도구 변경" && !selection) return false;
    if (event.forwarded || event.files.length || this.level(binding.kind) === "off") return true;
    const chatId = event.chat.chatId;
    if (selection) {
      if (!messengerMay(this.level(binding.kind), "answer")) { await reply("지휘 범위를 확인해 주세요."); return true; }
      const sheet = this.store.toolsSheet(binding.id, chatId, event.replyTo, event.thread);
      if (!sheet) { await reply("먼저 ‘도구 변경’으로 목록을 열고 그 메시지에 답장해 주세요."); return true; }
      const numbers = [...new Set(selection[1]!.trim().split(/[,\s]+/).map(Number))];
      if (!numbers.length || numbers.some((n) => !Number.isSafeInteger(n) || n < 1 || n > sheet.items.length)) { await reply("표시된 항목 번호를 골라 주세요."); return true; }
      try {
        const result = await this.amend.toolsAnswer(sheet.teamId, { key: sheet.key, choice: "recheck", lines: numbers.map((n) => sheet.items[n - 1]!.text) }, binding.kind);
        await reply(result.line);
      } catch (error) { await reply(error instanceof Error ? error.message : CARD_CHANGED); }
      return true;
    }
    const team = this.team(binding, event);
    if (!team) { await reply("확인할 팀의 업무 가닥에서 ‘도구 변경’을 보내 주세요."); return true; }
    const sheet = this.amend.toolsOpen(team.id, true);
    if (!sheet) { await reply("이 팀의 승인판에 확인할 도구 변경이 없습니다."); return true; }
    const thread = binding.kind === "slack" ? event.thread ?? event.messageId : event.thread;
    const to = { chatId, ...(thread ? { thread } : {}), ...(binding.kind === "telegram" && event.messageId ? { replyTo: event.messageId } : {}) };
    const text = [`${sheet.title} · 도구 변경 · 승인판 ${sheet.planHash.slice(0, 12)}`, ...sheet.changes.map((c) => c.line),
      ...sheet.items.map((item, i) => `${i + 1}. ${item.text} · 이유: ${item.why} · 마지막 확인: ${item.lastCaught}`),
      "다시 살필 항목은 ‘도구 다시 1, 3’처럼 이 메시지에 답장해 주세요. 현재 계획은 새 판을 승인할 때까지 유지됩니다."].join("\n");
    const saved = sheet.pending ? sheet.items.flatMap((item, i) => sheet.pending!.lines.includes(item.text) ? [i + 1] : []) : [];
    const status = !sheet.pending ? "" : sheet.pending.state === "check"
      ? "\n이미 고른 항목 " + saved.join(", ") + "의 전달 여부를 크리에이터 대화에서 확인해 주세요."
      : "\n보관한 선택을 이어 보내려면 ‘도구 다시 " + saved.join(", ") + "’라고 답해 주세요.";
    const messageId = await this.reach?.say(binding.id, `tools-sheet:${binding.id}:${event.eventId}`, { text: text + status, to, plain: true,
      buttons: sheet.pending ? [] : [[{ kind: "tools-keep", label: "그대로 둔다", data: { team: team.id, key: sheet.key } }]] });
    if (messageId) this.store.keepToolsSheet(binding.id, chatId, messageId, thread ?? null, sheet);
    return true;
  }

  placed(adapter: ChannelAdapter, binding: Binding, event: Line, reply: Reply) { return this.message(adapter, binding, event, reply); }

  async button(adapter: ChannelAdapter, binding: Binding, event: Extract<Inbound, { type: "button" }>, row: ButtonRow) {
    if (row.kind !== "tools-keep") return false;
    const sheet = event.messageId ? this.store.toolsSheet(binding.id, event.chat.chatId, event.messageId) : null;
    const data = JSON.parse(row.data ?? "{}") as { team?: string; key?: string };
    let result = CARD_CHANGED as string;
    if (messengerMay(this.level(binding.kind), "tools-keep") && sheet?.key === data.key && sheet && sheet.teamId === data.team) {
      try { result = (await this.amend.toolsAnswer(sheet.teamId, { key: sheet.key, choice: "keep" }, binding.kind)).line; }
      catch (error) { result = error instanceof Error ? error.message : CARD_CHANGED; }
    }
    await adapter.ackButton(event.ackHandle, result);
    return true;
  }
}
