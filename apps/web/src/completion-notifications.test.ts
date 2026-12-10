import { describe, expect, it } from "vitest";
import type { ImageInfo, SequencedEvent, TranscriptItem } from "@workbench/contracts";
import { EngineDrawings } from "./completion-notifications.ts";

// (0.6.2 B3) The work's drawing session drawing for another conversation's engine (workbench-draw): that conversation,
// still at work, tells the person; the drawing session's turn end makes no toast or sound. A picture the person asked
// for with the 그림 switch, or one that came after the engine stopped waiting, is told as before.

let seq = 0;
const upsert = (sessionId: string, item: TranscriptItem) => ({ type: "item.upserted", sessionId, item, seq: ++seq, at: 1 }) as SequencedEvent;
const end = (sessionId: string) => upsert(sessionId, { kind: "turnEnd", id: `end:${seq}`, status: "completed", durationMs: 1, at: 1 });
const card = (sessionId: string, image: Partial<ImageInfo>) => upsert(sessionId, {
  kind: "image", id: `image:${image.id ?? "d1"}`, at: 1,
  image: { id: "d1", workId: "w", originSessionId: "claude", drawSessionId: "helper", status: "drawing", brief: "개념도", template: null, aspect: "auto", transparent: false, prompt: "개념도", revisedPrompt: null, path: null, relPath: null, width: null, height: null, bytes: null, insertInto: null, error: null, createdAt: 1, finishedAt: null, ...image },
});

describe("EngineDrawings", () => {
  it("quiets the drawing session's end while the engine that asked is at work, and only then", () => {
    const drawings = new EngineDrawings();
    let working = true;
    const atWork = (id: string) => id === "claude" && working;
    // The card in the conversation that asked says nothing about the drawing session.
    expect(drawings.quiet(card("claude", { by: "engine" }), atWork)).toBe(false);
    expect(drawings.quiet(card("helper", { by: "engine" }), atWork)).toBe(false);
    expect(drawings.quiet(card("helper", { by: "engine", status: "done" }), atWork)).toBe(false);
    expect(drawings.quiet(end("helper"), atWork)).toBe(true);
    // Any other turn of the drawing session (or of another conversation) is told.
    expect(drawings.quiet(end("helper"), atWork)).toBe(false);
    expect(drawings.quiet(end("claude"), atWork)).toBe(false);
    // Asked with the switch (no `by`): told.
    expect(drawings.quiet(card("helper", { id: "d2" }), atWork)).toBe(false);
    expect(drawings.quiet(end("helper"), atWork)).toBe(false);
    // The engine stopped waiting before the picture came: told.
    drawings.quiet(card("helper", { id: "d3", by: "engine" }), atWork);
    working = false;
    expect(drawings.quiet(end("helper"), atWork)).toBe(false);
  });
});
