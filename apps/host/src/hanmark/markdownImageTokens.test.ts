import assert from "node:assert/strict";
import { describe, it } from "vitest";
import {
  markdownImageTokens,
  transformMarkdownImageTokens
} from "./markdownImageTokens.ts";

describe("Markdown image token scanner", () => {
  it("keeps percent-encoded Korean paths with balanced parentheses intact", () => {
    const source =
      "01.%20핵심연구(기본연구A)%20신규과제%20연구계획서(대표업적%20포함)-image_001.bmp";
    const markdown = `![](${source})`;
    assert.deepEqual(markdownImageTokens(markdown).map((token) => token.source), [source]);
  });

  it("supports angle destinations, escaped parentheses, and optional titles", () => {
    const markdown = [
      "![공백](<attachments/my photo.png>)",
      "![괄호](attachments/a\\(b\\).png \"설명\")"
    ].join(" ");
    assert.deepEqual(
      markdownImageTokens(markdown).map(({ alt, source }) => ({ alt, source })),
      [
        { alt: "공백", source: "attachments/my photo.png" },
        { alt: "괄호", source: "attachments/a(b).png" }
      ]
    );
  });

  it("rewrites only complete image spans", () => {
    const markdown = "앞 ![그림](folder/a(b).bmp) 뒤 [링크](page)";
    assert.equal(
      transformMarkdownImageTokens(markdown, (token) => `![[${token.source}]]`),
      "앞 ![[folder/a(b).bmp]] 뒤 [링크](page)"
    );
  });
});

// HanMark 3.0.1 (R-038): ported from tests/markdownImageTokens.test.ts, plus the network-path case of the same change.
describe("Markdown image token scanner (3.0.1)", () => {
  it("reads a pasted local path with spaces as one destination, before a title or the closing parenthesis (R-038)", () => {
    const markdown = [
      "![사진](C:\\Users\\사용자 이름\\Desktop\\사진 1.png)",
      "![제목 있음](C:\\My Pics\\a.png \"설명\")",
      "![끝 공백](x y )",
      "![평범](plain.png)"
    ].join(" ");
    assert.deepEqual(
      markdownImageTokens(markdown).map(({ source }) => source),
      ["C:\\Users\\사용자 이름\\Desktop\\사진 1.png", "C:\\My Pics\\a.png", "x y", "plain.png"]
    );
  });

  it("keeps the two leading backslashes of a Windows network path (R-038)", () => {
    assert.deepEqual(markdownImageTokens("![망](\\\\server\\share\\a.png)").map(({ source }) => source), ["\\\\server\\share\\a.png"]);
  });
});
