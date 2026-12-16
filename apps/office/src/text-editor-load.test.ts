import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

// 0.6.4 H1 (the owner: "Workbench 탭 안에서 HTML을 열면 상당히 버벅거린다"): a Markdown or HTML tab loaded the Word / ODT
// export engine — about 1 MB of script (the converter, its math and metafile parts, the zip library) — every time it
// opened, though only an export needs it. The engine is reached through a dynamic import now, as HTML's own Word
// export already was.
it("the text editors load the Word export engine only when an export is asked for", () => {
  const source = readFileSync(new URL("./text-editor.ts", import.meta.url), "utf8");
  const staticImports = source.split("\n").filter((line) => /^import\s/.test(line));
  expect(staticImports.filter((line) => /text-word-output|text-word-engine|html-docx/.test(line))).toEqual([]);
  expect(source.match(/await import\("\.\/text-word-output\.ts"\)/g)).toHaveLength(2);
  expect(source.match(/await import\("\.\/html-docx\.ts"\)/g)).toHaveLength(2);
});
