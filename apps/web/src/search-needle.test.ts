// The text of a search field as it is searched while typing (contracts searchNeedle, 0.5.7).
import { describe, expect, it } from "vitest";
import { searchNeedle } from "@workbench/contracts";

describe("search as you type: field text → needle", () => {
  it.each([
    // [field text, query, typing]
    ["ㄱ", "", false],
    ["거", "거", true],
    ["검", "검", true],
    ["검ㅅ", "검", true],
    ["검새", "검새", true],
    ["검색", "검색", true],
    ["검색 ", "검색", false],
    ["검색 ㄱ", "검색", false],
    ["강의 계ㅎ", "강의 계", true],
    ["ㅎㅎ", "", false],
    ["lec", "lec", true],
    ["lecture ", "lecture", false],
    ['"채점 기준"', '"채점 기준"', false],
    ["채점 -초안", "채점 -초안", false],
    ["path:수업", "path:수업", false],
    ["#평가", "#평가", false],
    ["가나다".normalize("NFD"), "가나다", true],
    ["", "", false],
  ])("%j → %j (typing %s)", (text, query, typing) => {
    expect(searchNeedle(text)).toEqual({ query, typing });
  });
});
