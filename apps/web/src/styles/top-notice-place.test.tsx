// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { readFileSync } from "node:fs";

// Vitest empties CSS imports, so the sheets are read from disk and applied through jsdom's parser.
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const SHEETS = [read("./tokens.css"), read("./base.css"), read("../styles.css"), read("./foundation.css"), read("./hig-shell.css")];
afterEach(() => { document.head.innerHTML = ""; document.body.innerHTML = ""; });

// U38: the standing layout notice (two long buttons, stays until answered) was drawn in the title's
// slot and, at 1000–1280 px, over 기기 연결 / 새로 만들기. It has its own row under the top bar's
// controls, across the whole width; the title stays readable beside it.
it("the standing layout notice has its own row under the top bar, and the title is not faded for it", () => {
  for (const style of SHEETS) document.head.append(Object.assign(document.createElement("style"), { textContent: style }));
  document.body.innerHTML = `<header class="topbar has-standing-notice"><div class="topbar-left"></div><button class="topbar-title">회의록</button>
    <div class="top-notice layout-problem" data-kind="error"><span class="top-notice-text">다른 창에서 이 작업 폴더의 배치를 바꿨습니다.</span></div><div class="topbar-right"></div></header>`;
  const notice = getComputedStyle(document.querySelector(".top-notice")!);
  expect(notice.gridRow).toMatch(/^2/);
  expect(notice.gridColumn.replace(/\s/g, "")).toBe("1/-1");
  expect(getComputedStyle(document.querySelector(".topbar")!).height).not.toBe("48px");
  expect(getComputedStyle(document.querySelector(".topbar-title")!).opacity).not.toBe("0");
});

// 0.6.4: there can be two or three standing notices at once (the layout, the changed access default, the secret
// store). They were all put in the same cell, one over another; each has its own row, and its words are never cut.
it("standing notices that are up together each take a row, and say all their words", () => {
  for (const style of SHEETS) document.head.append(Object.assign(document.createElement("style"), { textContent: style }));
  document.body.innerHTML = `<header class="topbar has-standing-notice"><div class="topbar-left"></div><button class="topbar-title">회의록</button>
    <div class="top-notice layout-problem" data-kind="error"><span class="top-notice-text">다른 창에서 이 작업 폴더의 배치를 바꿨습니다.</span></div>
    <div class="top-notice layout-problem access-notice" data-kind="info"><span class="top-notice-text">새 대화의 권한 기본값이 바뀌었습니다.</span></div>
    <div class="top-notice layout-problem vault-problem" data-kind="error"><span class="top-notice-text">비밀 보관함을 열지 못했습니다.</span></div><div class="topbar-right"></div></header>`;
  const rows = [...document.querySelectorAll(".top-notice")].map((notice) => getComputedStyle(notice).gridRow.split("/")[0]!.trim());
  expect(rows).toEqual(["2", "3", "4"]);
  const words = getComputedStyle(document.querySelector(".access-notice .top-notice-text")!);
  expect(words.whiteSpace).toBe("normal");
});
