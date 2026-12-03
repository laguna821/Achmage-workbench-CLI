import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { MobileStore } from "./cardmsg-store.ts";

it("restores independent question prompts and expires them without consuming another binding's reply", () => {
  const dir = mkdtempSync(join(tmpdir(), "wb-prompts-"));
  const file = join(dir, "test.sqlite");
  let db = new DatabaseSync(file);
  try {
    let store = new MobileStore(db);
    const first = { cardId: "plan", revision: "revision", chatId: "shared", thread: "topic", messageId: "card", choiceId: "plan-question:a", until: 80 };
    store.awaitReply("a", first);
    store.attachReplyPrompt("a", "plan", "revision", first.choiceId, "prompt");
    store.awaitReply("a", { ...first, choiceId: "plan-question:b", until: 70 });
    store.awaitReply("b", first);
    db.close();
    db = new DatabaseSync(file);
    store = new MobileStore(db);
    const rows = store.pendingReplies("a", "shared", 60);
    expect(rows.map(row => row.choiceId)).toEqual(["plan-question:a", "plan-question:b"]);
    expect(rows[0]?.promptId).toBe("prompt");
    expect(store.pendingReplies("a", "other", 60)).toEqual([]);
    expect(store.takeReply("b", rows[0]!.id)).toBe(false);
    expect(store.pendingReplies("a", "shared", 70).map(row => row.choiceId)).toEqual(["plan-question:a"]);
    expect(store.takeReply("a", rows[0]!.id)).toBe(true);
    expect(store.takeReply("a", rows[0]!.id)).toBe(false);
    expect(store.pendingReplies("b", "shared", 79)).toHaveLength(1);
    expect(store.pendingReplies("b", "shared", 80)).toEqual([]);
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});
