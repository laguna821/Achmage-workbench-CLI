import { mkdirSync } from "node:fs";
import { basename, join } from "node:path";
import { HANDOVER_WORD, WEEKLY_LAPSE_DAYS, messengerMay, type ChannelKind, type MessengerCommand, type WeeklyAnswer, type WeeklyPage, type WorkflowRun } from "@workbench/contracts";
import { writeAtomic } from "../atomic-write.ts";
import type { ChannelExtension, ChannelReach } from "../channels/core.ts";
import type { MobileStore, PlaceRow } from "../channels/cardmsg-store.ts";
import type { Binding, ButtonRow, ChannelStore } from "../channels/store.ts";
import type { ChannelAdapter, Inbound } from "../channels/types.ts";
import type { SheetService } from "./sheet-service.ts";
import type { SheetStore } from "./sheet-store.ts";
import { day, when } from "./sheet-text.ts";

// The pages made by rule in the messenger (0.5.8 unit 55c). A module joined to the channel core BEFORE the mobile command
// module (main.ts order), so its own line is seen first; every other line goes on.
//
//  - 「넘겨주는 글」 typed in a run's 줄기 (its Telegram project topic, its Slack run thread, a reply to one of its cards):
//    the page is made now (a new revision of the project's document, as the PC's key does) and sent there as the file it
//    is. Reading only — allowed at every command level but 「끔」. Nothing goes to an engine.
//  - A weekly page the attention number admitted (`weekly_page`): one message in each paired chat's main line with the
//    page as a file and when it goes away; when it lapses or is kept, the message is edited to say so. Nothing else.

export const LINES = {
  noRun: "이 자리의 일감을 찾지 못했습니다. 넘겨주는 글은 일감의 줄기(프로젝트 주제 · 일감 스레드)에서 「넘겨주는 글」이라고 적어 주세요.",
  made: (title: string, revision: number | null) => `${title}${revision ? ` (${revision}판)` : ""} — 기록에서 규칙으로 만든 글입니다. 파일 그대로 건네면 됩니다.`,
  weekly: (page: WeeklyPage) => `주간 돌아보기 한 장이 왔습니다 (${day(page.from)} ~ ${day(page.until - 1)}). 첨부한 업무 기록과 질문을 확인하고 「남기기」를 누르면 지금 보이는 한 장을 노트로 보관합니다. ${page.sheet.reflection ? "내 응답도 남기려면 이 안내에 「주간지 남기기」와 줄을 바꿔 「4. 내 응답」처럼 원하는 질문 번호와 답을 적어 주세요. " : ""}그대로 두면 ${when(page.lapseAt)}에 사라집니다(${WEEKLY_LAPSE_DAYS}일).`,
  lapsed: "이 주간 돌아보기 초대는 기한이 지나 사라졌습니다.",
  kept: "이 주간 돌아보기는 노트로 남겼습니다.",
};

/** 「넘겨주는 글」 (alone on its line, a full stop or a question mark allowed). */
export const isHandoverWord = (text: string) => new RegExp(`^\\s*${HANDOVER_WORD}\\s*(?:주세요|줘|좀)?\\s*[.!?。？]?\\s*$`).test(text.normalize("NFC"));

export type SheetMessengerDeps = {
  sheets: SheetService;
  store: SheetStore;
  mobile: MobileStore;
  channels: ChannelStore;
  runs: () => WorkflowRun[];
  level: (kind: ChannelKind) => MessengerCommand;
  dataDir: string;
};

export class SheetMessenger implements ChannelExtension {
  private readonly deps: SheetMessengerDeps;
  private reach: ChannelReach | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  constructor(deps: SheetMessengerDeps) { this.deps = deps; }

  attach(reach: ChannelReach) { this.reach = reach; }
  async idle() { for (let round = 0; round < 3; round += 1) { await this.chain; await new Promise((done) => setTimeout(done, 1)); } }

  private placeOfLine(binding: Binding, event: Extract<Inbound, { type: "message" }>): { place: PlaceRow | null; runId: string | null } {
    const store = this.deps.mobile;
    const chatId = event.chat.chatId;
    const card = event.replyTo ? store.byMessage(binding.id, event.replyTo, event.chat.chatId) : event.thread ? store.byMessage(binding.id, event.thread, event.chat.chatId) : null;
    let place = event.thread ? store.placeByRef(binding.id, event.thread, chatId) : null;
    if (!place && chatId !== binding.chatId) place = store.channelPlace(chatId);
    return { place, runId: card?.card.runId ?? null };
  }

  private runOf(place: PlaceRow | null, cardRun: string | null): WorkflowRun | null | "none" {
    const runs = this.deps.runs();
    if (cardRun) return runs.find((run) => run.id === cardRun) ?? "none";
    if (place?.key.startsWith("run:")) return runs.find((run) => run.id === place.key.slice(4)) ?? "none";
    if (place?.key.startsWith("project:")) {
      const of = runs.filter((run) => run.workId === place.key.slice(8));
      const live = of.filter((run) => run.state !== "done" && run.state !== "cancelled" && run.state !== "failed");
      if (live.length === 1) return live[0]!;
      return [...of].sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? "none";
    }
    return null;
  }

  async placed(_adapter: ChannelAdapter, binding: Binding, event: Extract<Inbound, { type: "message" }>, reply: (text: string, part?: string) => Promise<unknown>): Promise<boolean> {
    const ref = event.replyTo ?? event.thread;
    if (ref && event.chat.chatId === binding.chatId) {
      const id = this.deps.store.weekForMessage(binding.id, ref) ?? (event.thread && event.thread !== ref ? this.deps.store.weekForMessage(binding.id, event.thread) : null);
      if (id) {
        if (event.forwarded || event.files.length || !/^주간지 남기기(?:\r?\n|$)/.test(event.text)) {
          await reply("이 주간지는 버튼으로 보관할 수 있습니다. 내 응답은 「주간지 남기기」 다음 줄에 질문 번호와 함께 직접 적어 주세요.", "weekly");
          return true;
        }
        if (!messengerMay(this.deps.level(binding.kind), "weekly-keep")) {
          await reply("현재 이 메신저의 지휘 범위에서는 주간지를 보관할 수 없습니다.", "weekly");
          return true;
        }
        try {
          const line = this.save(binding, id, weeklyReplyAnswers(event.text));
          await reply(line, "weekly");
        } catch (error) { await reply(error instanceof Error ? error.message : "주간지를 남기지 못했습니다.", "weekly"); }
        return true;
      }
    }
    if (event.files.length || event.forwarded || !isHandoverWord(event.text)) return false;
    if (this.deps.level(binding.kind) === "off") return false;
    const { place, runId } = this.placeOfLine(binding, event);
    const run = this.runOf(place, runId);
    if (run === null) return false;
    if (run === "none") { await reply(LINES.noRun, "sheet"); return true; }
    try {
      const file = await this.deps.sheets.handoverFile(run.id);
      if (!file) { await reply(LINES.noRun, "sheet"); return true; }
      const to = { ...(event.chat.chatId !== binding.chatId ? { chatId: event.chat.chatId } : {}), ...(event.thread ? { thread: event.thread } : event.replyTo ? { replyTo: event.replyTo } : {}) };
      this.reach?.audit(binding, "sheet.handover", { target: run.id });
      await this.reach?.say(binding.id, `sheet-h:${binding.kind}:${event.eventId}`, { text: LINES.made(file.title, null), ...(Object.keys(to).length ? { to } : {}), files: [{ path: file.path, name: file.name, mime: "text/markdown" }] });
    } catch (error) {
      await reply(error instanceof Error ? error.message : String(error), "sheet");
    }
    return true;
  }

  private save(binding: Binding, id: string, answers?: WeeklyAnswer[]): string {
    const alreadyKept = this.deps.store.page(id)?.state === "kept";
    const kept = this.deps.sheets.keep(id, answers).kept!;
    if (alreadyKept) return `이미 「${basename(kept.path)}」를 남겼습니다.`;
    this.reach?.audit(binding, "weekly.keep", { target: id, result: kept.where });
    const where = kept.where === "vault" ? "볼트의 받은편지함" : "Workbench의 주간 돌아보기 폴더";
    return `${where}에 「${basename(kept.path)}」를 남겼습니다.`;
  }

  async button(adapter: ChannelAdapter, binding: Binding, event: Extract<Inbound, { type: "button" }>, row: ButtonRow): Promise<boolean> {
    if (row.kind !== "weekly-keep") return false;
    const id = row.data && (JSON.parse(row.data) as { page?: string }).page;
    const notice = id && this.deps.store.messages(id).find((entry) => entry.bindingId === binding.id && entry.messageId === row.messageId);
    if (!id || !notice || notice.state !== "sent") {
      await adapter.ackButton(event.ackHandle, "이미 닫힌 주간지입니다.");
      return true;
    }
    try {
      const line = this.save(binding, id);
      await adapter.ackButton(event.ackHandle, "주간지를 남겼습니다.");
      await this.reach?.reply(binding.id, `weekly-kept:${id}:${binding.id}`, line);
    } catch (error) {
      await adapter.ackButton(event.ackHandle, error instanceof Error ? error.message : "주간지를 남기지 못했습니다.");
    }
    return true;
  }

  /** The sheet service's hook: an admitted weekly page goes out once; a lapsed / kept one's messages say so. */
  weeklyChanged(page: WeeklyPage) {
    const run = async () => {
      const reach = this.reach;
      if (!reach?.running) return;
      if (page.state === "offered") {
        if (!page.messenger || !page.sheet.markdown) return;
        const dir = join(this.deps.dataDir, "sheets", "weekly");
        mkdirSync(dir, { recursive: true });
        const path = join(dir, `주간 돌아보기 ${page.week}.md`);
        writeAtomic(path, page.sheet.markdown);
        for (const binding of this.deps.channels.bindings().filter((entry) => !entry.revokedAt)) {
          if (this.deps.store.messages(page.id).some((row) => row.bindingId === binding.id)) continue;
          const messageId = await reach.say(binding.id, `weekly:${page.id}:${binding.id}`, { text: LINES.weekly(page), buttons: [[{ label: "남기기", kind: "weekly-keep", set: `weekly:${page.id}`, ttl: Math.max(1, page.lapseAt - this.deps.sheets.now()), data: { page: page.id } }]], files: [{ path, name: `주간 돌아보기 ${page.week}.md`, mime: "text/markdown" }] });
          this.deps.store.putMessage({ pageId: page.id, bindingId: binding.id, messageId, state: "sent" });
        }
        return;
      }
      if (page.state !== "lapsed" && page.state !== "kept") return;
      for (const row of this.deps.store.messages(page.id)) {
        if (row.state === "closed") continue;
        this.deps.store.putMessage({ ...row, state: "closed" });
        if (row.messageId) {
          this.deps.channels.retireMessage(row.bindingId, row.messageId, this.deps.sheets.now());
          await reach.edit(row.bindingId, row.messageId, page.state === "kept" ? LINES.kept : LINES.lapsed);
        }
      }
    };
    const next = this.chain.then(run, run);
    this.chain = next.catch((error: unknown) => console.error("sheets messenger:", error instanceof Error ? error.message : error));
  }
}

/** A reply to the offered week, with an explicit save command and the questions the person chose. */
function weeklyReplyAnswers(text: string): WeeklyAnswer[] {
  const answers: WeeklyAnswer[] = [];
  for (const line of text.replace(/\r\n?/g, "\n").split("\n").slice(1)) {
    const start = /^([DIKM1-5])[.)] (.*)$/.exec(line);
    if (start) {
      const label = start[1]!;
      answers.push({ prompt: /[DIKM]/.test(label) ? "DIKM".indexOf(label) : Number(label) - 1, text: start[2]! });
    }
    else if (answers.length) answers[answers.length - 1]!.text += `\n${line}`;
    else if (line.trim()) throw new Error("각 응답은 질문 번호로 시작해 주세요. 예) 4. 다음 수업에 적용했다.");
  }
  return answers;
}
