// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NotePreview, splitFrontMatter } from "./front-matter.tsx";
import { ObsidianMarkdown, obsidianComponents } from "./obsidian.tsx";

// 0.5.8 51g item 6: the kept note's front matter was drawn as a large heading in the document viewer's 미리보기 — the
// closing `---` made the property lines a setext <h2>. The viewer now shows the properties as a quiet block, for every note.

afterEach(cleanup);

const KEPT = `---
title: "MFT는 정말 짧아야 할까 — 커피챗 2026-12-02"
created: 2026-12-02
source: "Workbench 커피챗 · MFT 연구 전문가"
---

# MFT는 정말 짧아야 할까 — 커피챗 2026-12-02

전문가와 나눈 이야기에서 남긴 노트입니다.

## 내 말

> 학생이 처음 말을 꺼내기까지 시간이 걸렸어요.
`;
const components = obsidianComponents({});

describe("item 6: the cause, pinned", () => {
  it("rendered as plain Markdown, the front matter becomes a heading (CommonMark setext)", () => {
    const { container } = render(<ObsidianMarkdown components={components}>{KEPT}</ObsidianMarkdown>);
    expect([...container.querySelectorAll("h1, h2")].some((heading) => heading.textContent?.includes("title:"))).toBe(true);
  });
});

describe("item 6: splitFrontMatter", () => {
  it.each<[string, string, string | null, string]>([
    ["none", "# 제목\n본문", null, "# 제목\n본문"],
    ["simple", "---\na: 1\n---\n# 제목", "a: 1\n", "# 제목"],
    ["CRLF", "---\r\na: 1\r\n---\r\n# 제목", "a: 1\r\n", "# 제목"],
    ["a BOM first", "﻿---\na: 1\n---\n본문", "a: 1\n", "본문"],
    ["YAML's document end `...`", "---\na: 1\n...\n본문", "a: 1\n", "본문"],
    ["empty properties", "---\n---\n본문", "", "본문"],
    ["closed at the very end", "---\na: 1\n---", "a: 1\n", ""],
    ["never closed: not front matter", "---\na: 1\n본문", null, "---\na: 1\n본문"],
    ["a rule later in the text is not front matter", "본문\n\n---\n\n더", null, "본문\n\n---\n\n더"],
    ["`----` is not an opening fence", "----\na\n---\n본문", null, "----\na\n---\n본문"],
    ["a `---` inside a value line is not the end", "---\nnote: a --- b\n---\n본문", "note: a --- b\n", "본문"],
  ])("%s", (_label, text, front, body) => {
    expect(splitFrontMatter(text)).toEqual({ front, body });
  });
});

describe("item 6: the document viewer's preview (NotePreview), every note", () => {
  it("the kept note: properties in a quiet block, verbatim; the note's own title is the only big heading", () => {
    const { container } = render(<NotePreview components={components} text={KEPT} />);
    const block = container.querySelector("[data-front-matter]")!;
    expect(block.getAttribute("aria-label")).toBe("속성");
    expect(block.textContent).toBe(`title: "MFT는 정말 짧아야 할까 — 커피챗 2026-12-02"\ncreated: 2026-12-02\nsource: "Workbench 커피챗 · MFT 연구 전문가"`);
    const headings = [...container.querySelectorAll("h1, h2, h3")].map((heading) => heading.textContent);
    expect(headings).toEqual(["MFT는 정말 짧아야 할까 — 커피챗 2026-12-02", "내 말"]);
    expect(container.querySelector("hr")).toBeNull();
  });

  it("opens a kept utterance in its recorded session at the original transcript item", () => {
    const open = vi.fn();
    const sourceAction = vi.fn((sessionId: string, itemId: string) => sessionId === "s1" && itemId === "user:2" ? open : null);
    const { getByRole, getByText } = render(<NotePreview components={components} sourceAction={sourceAction} text={"[내 발언 원문](workbench://session/s1#user%3A2)\n\n[옛 원문](workbench://session/missing#user%3A1)"} />);
    fireEvent.click(getByRole("button", { name: "내 발언 원문" }));
    expect(sourceAction).toHaveBeenCalledWith("s1", "user:2");
    expect(open).toHaveBeenCalledOnce();
    expect(getByText("옛 원문 (원문을 찾을 수 없음)")).toBeTruthy();
  });

  it("a note without front matter renders exactly as before", () => {
    const text = "# 제목\n\n본문\n\n---\n\n더";
    const before = render(<ObsidianMarkdown components={components}>{text}</ObsidianMarkdown>).container.innerHTML;
    cleanup();
    const { container } = render(<NotePreview components={components} text={text} />);
    expect(container.innerHTML).toBe(before);
    expect(container.querySelector("[data-front-matter]")).toBeNull();
  });

  it("empty properties draw no block", () => {
    const { container } = render(<NotePreview components={components} text={"---\n---\n본문"} />);
    expect(container.querySelector("[data-front-matter]")).toBeNull();
    expect(container.textContent).toBe("본문");
  });
});
