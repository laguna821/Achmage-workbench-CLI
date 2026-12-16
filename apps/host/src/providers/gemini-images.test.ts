import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PictureWatch, agyBrainRoot, brainPictures, isImageSubagent, looksLikeQuota, parseAgyUsage, quotaLine, subagentBrief, withoutBrainLinks } from "./gemini-images.ts";

// 1x1 PNG and the first bytes of a JPEG (enough for the sniff).
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082", "hex");
const JPG = Buffer.from("ffd8ffe000104a46494600010100000100010000ffd9", "hex");

// The call agy 1.5.28 sent in the G0 probe (2026-12-10), as the gateway merges it.
const SUBAGENT = {
  toolCallId: "call_1",
  name: "invoke_subagent",
  kind: "other",
  title: "Run invoke_subagent",
  status: "in_progress",
  rawInput: { Prompt: "Generate an app icon image file: a blue paper airplane in a simple flat vector style.\nPlease save the output PNG.", Role: "Icon Image Generator", TypeName: "image-generator" },
};

// `agy usage --json` as agy 1.5.28 printed it (2026-12-11).
const USAGE = JSON.stringify({ conversation_id: "", status: "SUCCESS", response: "Gemini Models\tWeekly Limit Remaining\t70%\t2026-12-14T06:35:40Z\n", command: { name: "usage", data: { description: "…", groups: [{ name: "Gemini Models", description: "Models within this group: Gemini 4 Hydrogen", buckets: [{ id: "gemini-weekly", name: "Weekly Limit Remaining", description: "…", window: "weekly", remaining_fraction: 0.6961168050765991, reset_time: "2026-12-14T06:35:40Z" }] }] } } });

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "wb-brain-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("agy's picture folder", () => {
  it("lies under the home agy runs with", () => {
    expect(agyBrainRoot({ HOME: "/home/a" })).toBe(join("/home/a", ".gemini", "antigravity-cli", "brain"));
    expect(agyBrainRoot({ USERPROFILE: "C:\\Users\\a" })).toBe(join("C:\\Users\\a", ".gemini", "antigravity-cli", "brain"));
    expect(agyBrainRoot({}, "/fallback")).toBe(join("/fallback", ".gemini", "antigravity-cli", "brain"));
    // Windows: agy keeps its folder under the user profile even where HOME is set (Git for Windows).
    expect(agyBrainRoot({ HOME: "/c/Users/a", USERPROFILE: "C:\\Users\\a" }, undefined, "win32")).toBe(join("C:\\Users\\a", ".gemini", "antigravity-cli", "brain"));
  });

  it("knows agy's image subagent and its brief", () => {
    expect(isImageSubagent(SUBAGENT)).toBe(true);
    expect(isImageSubagent({ ...SUBAGENT, name: undefined })).toBe(true);
    expect(isImageSubagent({ ...SUBAGENT, rawInput: { Prompt: "x", Role: "Researcher", TypeName: "research" } })).toBe(false);
    expect(isImageSubagent({ toolCallId: "c2", name: "run_command", kind: "execute", title: "ls", rawInput: { CommandLine: "ls" } })).toBe(false);
    expect(isImageSubagent(undefined)).toBe(false);
    expect(subagentBrief(SUBAGENT)).toBe("Generate an app icon image file: a blue paper airplane in a simple flat vector style.");
    expect(subagentBrief({ ...SUBAGENT, rawInput: {} })).toBeNull();
  });

  it("lists only picture files right in the folder", () => {
    writeFileSync(join(dir, "a_1.png"), PNG);
    writeFileSync(join(dir, "b_2.jpg"), JPG);
    writeFileSync(join(dir, "notes.md"), "x");
    mkdirSync(join(dir, ".system_generated", "logs", "media"), { recursive: true });
    writeFileSync(join(dir, ".system_generated", "logs", "media", "step_8_media_0.jpg"), JPG);
    symlinkSync(join(dir, "a_1.png"), join(dir, "link.png"));
    expect(brainPictures(dir).map((picture) => picture.name).sort()).toEqual(["a_1.png", "b_2.jpg"]);
  });

  it("missing brain folder is quiet", () => {
    expect(brainPictures(join(dir, "nope"))).toEqual([]);
    expect(new PictureWatch(null, Date.now()).fresh()).toEqual([]);
    expect(new PictureWatch(join(dir, "nope"), Date.now()).fresh()).toEqual([]);
  });

  it("returns each new picture once, never one that was there before", () => {
    writeFileSync(join(dir, "old_1.png"), PNG);
    const watch = new PictureWatch(dir, Date.now());
    expect(watch.fresh(true)).toEqual([]);
    writeFileSync(join(dir, "new_2.png"), PNG);
    writeFileSync(join(dir, "new_3.jpg"), JPG);
    expect(watch.fresh(true).map((picture) => picture.name).sort()).toEqual(["new_2.png", "new_3.jpg"]);
    expect(watch.fresh(true)).toEqual([]);
  });

  it("during the turn takes a picture only once its size held still; at the turn's end at once", () => {
    const watch = new PictureWatch(dir, Date.now());
    writeFileSync(join(dir, "growing_6.png"), PNG.subarray(0, 40));
    expect(watch.fresh()).toEqual([]);
    writeFileSync(join(dir, "growing_6.png"), PNG);
    expect(watch.fresh()).toEqual([]);
    expect(watch.fresh().map((picture) => picture.name)).toEqual(["growing_6.png"]);
    const end = new PictureWatch(dir, Date.now());
    writeFileSync(join(dir, "last_7.png"), PNG);
    expect(end.fresh(true).map((picture) => picture.name)).toEqual(["last_7.png"]);
  });

  it("waits for a half-written file", () => {
    const watch = new PictureWatch(dir, Date.now());
    writeFileSync(join(dir, "slow_4.png"), Buffer.alloc(0));
    expect(watch.fresh(true)).toEqual([]);
    writeFileSync(join(dir, "slow_4.png"), PNG);
    expect(watch.fresh(true).map((picture) => picture.name)).toEqual(["slow_4.png"]);
  });

  it("leaves out a file older than the turn that was not seen before", () => {
    const watch = new PictureWatch(dir, Date.now());
    writeFileSync(join(dir, "copied_5.png"), PNG);
    const past = (Date.now() - 60_000) / 1000;
    utimesSync(join(dir, "copied_5.png"), past, past);
    expect(watch.fresh(true)).toEqual([]);
  });
});

describe("agy usage", () => {
  it("reads the buckets", () => {
    expect(parseAgyUsage(USAGE)).toEqual([{ name: "Weekly Limit Remaining", remaining: 0.6961168050765991, resetAt: Date.parse("2026-12-14T06:35:40Z") }]);
    expect(parseAgyUsage("not json")).toBeNull();
    expect(parseAgyUsage(JSON.stringify({ status: "SUCCESS" }))).toBeNull();
  });

  it("says the remaining quota and when it comes back", () => {
    const at = new Date(Date.parse("2026-12-14T06:35:40Z"));
    const when = `${at.getMonth() + 1}월 ${at.getDate()}일 ${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
    expect(quotaLine(parseAgyUsage(USAGE))).toBe(`남은 Gemini 한도 70% · ${when}에 다시 채워집니다`);
    expect(quotaLine([{ name: "x", remaining: 0, resetAt: null }])).toBe("남은 Gemini 한도 0%");
    expect(quotaLine(null)).toBeNull();
    expect(quotaLine([])).toBeNull();
  });

  it("knows a quota failure when it sees one", () => {
    expect(looksLikeQuota("RESOURCE_EXHAUSTED: quota")).toBe(true);
    expect(looksLikeQuota("You have reached your rate limit")).toBe(true);
    expect(looksLikeQuota("429 Too Many Requests")).toBe(true);
    expect(looksLikeQuota("주간 한도를 다 썼습니다")).toBe(true);
    expect(looksLikeQuota("network error")).toBe(false);
    expect(looksLikeQuota(null)).toBe(false);
  });
});

describe("agy's links into its own picture folder (0.6.4 G3)", () => {
  const brain = "/home/someone/.gemini/antigravity-cli/brain";
  it("keeps the words of a link into agy's folder and drops the link; other links stay", () => {
    const text = `그림이 완성되었습니다.\n- 생성된 이미지: [watercolor_cat_1797390418156.jpg](file://${brain}/20628d78-570b/watercolor_cat_1797390418156.jpg)\n- 참고: [문서](https://example.org/a) · [프로젝트 파일](file:///work/project/images/cat.jpg)`;
    const cleaned = withoutBrainLinks(text, brain);
    expect(cleaned).toContain("- 생성된 이미지: watercolor_cat_1797390418156.jpg\n");
    expect(cleaned).not.toContain("antigravity-cli/brain");
    expect(cleaned).toContain("[문서](https://example.org/a)");
    expect(cleaned).toContain("[프로젝트 파일](file:///work/project/images/cat.jpg)");
  });
  it("a bare address into the folder becomes the file's name; a name with spaces and Korean is read", () => {
    expect(withoutBrainLinks(`저장 위치: file://${brain}/abc/night_sky.png 입니다.`, brain)).toBe("저장 위치: night_sky.png 입니다.");
    expect(withoutBrainLinks(`[](file://${brain}/abc/%EB%B0%A4%ED%95%98%EB%8A%98.png)`, brain)).toBe("밤하늘.png");
    expect(withoutBrainLinks("링크가 없는 글", brain)).toBe("링크가 없는 글");
    // A folder that only begins like agy's is not agy's.
    expect(withoutBrainLinks(`[x](file://${brain}-other/a.png)`, brain)).toBe(`[x](file://${brain}-other/a.png)`);
  });
});
