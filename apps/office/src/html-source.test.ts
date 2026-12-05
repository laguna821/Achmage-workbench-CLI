import { describe, expect, it } from "vitest";
import { Text } from "@codemirror/state";
import { authoredHtmlSource, wrapHtmlSource } from "./html-source.ts";

describe("HTML source layout", () => {
  it("keeps prose and a large multi-line document wrapped", () => {
    expect(wrapHtmlSource(Text.of(["<p>첫 문장</p>"]))).toBe(true);
    expect(wrapHtmlSource(Text.of(Array(3500).fill("<p>두 번째 문장</p>")))).toBe(true);
  });

  it("rechecks the longest source line after pasting and undoing a compact deck", () => {
    const original = Text.of(["<!doctype html>", "<main>발표</main>"]);
    const deck = "<section>한글 발표</section>".repeat(5000);
    const pasted = original.replace(0, 0, Text.of([deck]));
    expect(wrapHtmlSource(pasted)).toBe(false);
    expect(pasted.sliceString(0, deck.length)).toBe(deck);
    expect(wrapHtmlSource(pasted.replace(0, deck.length, Text.empty))).toBe(true);
  });
});

it("returns the authored bytes when a read-only or undone document has mixed line endings", () => {
  const original = "\ufeff<!doctype html>\r\n<h1>발표</h1>\n<p>끝</p>\r\n";
  const reported = "\ufeff<!doctype html>\r\n<h1>발표</h1>\r\n<p>끝</p>\r\n";
  const exact = authoredHtmlSource(original);
  expect(exact(reported)).toBe(original);
  expect(exact(reported.replace("발표", "새 발표"))).toContain("새 발표");
});
