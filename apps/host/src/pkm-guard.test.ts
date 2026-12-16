import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CARD_LIMIT, claudeWriteGuard, codexSandbox, contextCard, guardDecision, shellWriteOps, shellWrites, vaultLines } from "./pkm-guard.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function place() {
  const dir = mkdtempSync(join(tmpdir(), "wb-guard-"));
  dirs.push(dir);
  const vault = join(dir, "My Vault");
  const work = join(dir, "work");
  mkdirSync(join(vault, "01. Inbox"), { recursive: true });
  mkdirSync(work, { recursive: true });
  symlinkSync(vault, join(work, "link-to-vault"));
  return { dir, vault, work };
}

describe("context card", () => {
  it("names the work, the vault rule and the pinned notes in at most 2 KB", () => {
    const card = contextCard({ title: "1주차 강의", folders: ["강의", "2026"], cwd: "/w/1", vault: "/v/Achmage", pinned: ["/v/Achmage/01. Inbox/a.md"] });
    expect(card).toContain("작업: 1주차 강의 · 분류: 강의 / 2026");
    expect(card).toContain("옵시디언 볼트(사람 원본, 읽기 전용): /v/Achmage");
    expect(card).toContain("- /v/Achmage/01. Inbox/a.md");
    const many = contextCard({ title: "t", folders: [], cwd: "/w", vault: "/v", pinned: Array.from({ length: 200 }, (_, index) => `/v/아주 긴 폴더 이름/노트 ${index}.md`) });
    expect(Buffer.byteLength(many, "utf8")).toBeLessThanOrEqual(CARD_LIMIT);
    expect(many).toMatch(/… 외 \d+개$/);
    expect(contextCard({ title: "x".repeat(5000), folders: [], cwd: "/w", vault: null, pinned: [] }).length).toBeLessThanOrEqual(CARD_LIMIT);
    expect(contextCard({ title: "t", folders: [], cwd: "/w", vault: null, pinned: [] })).not.toContain("볼트");
    // The folders the user hid in Notebook Navigator are hidden from the engines too.
    const hidden = contextCard({ title: "t", folders: [], cwd: "/w", vault: "/v", pinned: [], hidden: ["/90.*", "/Brain*"] });
    expect(hidden).toContain("- 사용자가 숨긴 폴더·파일(읽지도 찾지도 마세요): /90.*, /Brain*");
    // A long project still fits: decisions are dropped from the oldest before the limit.
    const long = contextCard({ title: "t", folders: [], cwd: "/w", vault: null, pinned: [], project: { note: "/w/t.md", exists: true, stage: "할일", tags: [], decisions: Array.from({ length: 5 }, (_, index) => `${index} ${"결정".repeat(200)}`), questions: ["질문"] } });
    expect(Buffer.byteLength(long, "utf8")).toBeLessThanOrEqual(CARD_LIMIT);
    expect(long).toContain("열린 질문:\n- 질문");
  });
});

describe("write guard", () => {
  it("denies file tools writing under the vault, through links and relative paths too", () => {
    const { vault, work } = place();
    expect(guardDecision("Write", { file_path: join(vault, "01. Inbox/new.md") }, work, [vault])).toContain("읽기 전용");
    expect(guardDecision("Edit", { file_path: "link-to-vault/01. Inbox/a.md" }, work, [vault])).toContain("읽기 전용");
    expect(guardDecision("NotebookEdit", { notebook_path: join(vault, "x.ipynb") }, work, [vault])).not.toBeNull();
    expect(guardDecision("Write", { file_path: join(work, "page.md") }, work, [vault])).toBeNull();
    expect(guardDecision("Read", { file_path: join(vault, "01. Inbox/a.md") }, work, [vault])).toBeNull();
    expect(guardDecision("Write", { file_path: join(vault, "x.md") }, work, [])).toBeNull();
  });

  it("denies shell commands that write into the vault, not those that only read it", () => {
    const { vault, work } = place();
    const q = (path: string) => `"${path}"`;
    const denied = [
      `echo 안녕 > ${q(join(vault, "01. Inbox/a.md"))}`,
      `cat x >> link-to-vault/b.md`,
      `cp notes.md ${q(join(vault, "01. Inbox"))}/`,
      `mv ${q(join(vault, "01. Inbox/a.md"))} ./a.md`,
      `rm -rf ${q(join(vault, "01. Inbox"))}`,
      `sed -i 's/a/b/' ${q(join(vault, "a.md"))}`,
      `printf x | tee ${q(join(vault, "t.md"))}`,
      `git -C ${q(vault)} commit -am x`,
      `ls; touch ${q(join(vault, "z.md"))}`,
    ];
    for (const command of denied) expect(guardDecision("Bash", { command }, work, [vault]), command).not.toBeNull();
    const allowed = [`cat ${q(join(vault, "01. Inbox/a.md"))}`, `ls ${q(vault)} 2>/dev/null`, `cp ${q(join(vault, "a.md"))} ./copy.md`, `rg 수업 ${q(vault)} > results.txt`, `grep -r x link-to-vault | head`];
    for (const command of allowed) expect(guardDecision("Bash", { command }, work, [vault]), command).toBeNull();
    expect(shellWrites("echo a 2>/dev/null >out.txt && cp a b c/")).toEqual(["out.txt", "c/"]);
  });

  // 0.6.4 (the owner, 2026-12-16): "내 볼트에 방금 만든 마크다운 갖다 놔" must work — a new file may be put in the vault;
  // a note that is there is never changed, moved or removed.
  it("새 파일만: a file tool may make a new file in the vault, never touch one that is there", () => {
    const { vault, work } = place();
    writeFileSync(join(vault, "01. Inbox/old.md"), "사람이 쓴 노트");
    expect(guardDecision("Write", { file_path: join(vault, "01. Inbox/new.md") }, work, [vault], "add")).toBeNull();
    expect(guardDecision("Write", { file_path: "link-to-vault/새 폴더/new.md" }, work, [vault], "add")).toBeNull();
    expect(guardDecision("Write", { file_path: join(vault, "01. Inbox/old.md") }, work, [vault], "add")).toContain("이미 있는 노트");
    expect(guardDecision("Edit", { file_path: join(vault, "01. Inbox/old.md") }, work, [vault], "add")).toContain("이미 있는 노트");
    expect(guardDecision("Edit", { file_path: join(vault, "01. Inbox/new.md") }, work, [vault], "add")).not.toBeNull();
    expect(guardDecision("NotebookEdit", { notebook_path: join(vault, "x.ipynb") }, work, [vault], "add")).not.toBeNull();
    // 읽기만 is what it was; 모두 guards nothing of the vault.
    expect(guardDecision("Write", { file_path: join(vault, "01. Inbox/new.md") }, work, [vault], "none")).toContain("읽기 전용");
    expect(guardDecision("Edit", { file_path: join(vault, "01. Inbox/old.md") }, work, [vault], "all")).toBeNull();
  });

  it("새 파일만: a command may put something new in the vault, not replace, change, move or remove what is there", () => {
    const { vault, work } = place();
    const inbox = join(vault, "01. Inbox");
    writeFileSync(join(inbox, "old.md"), "사람이 쓴 노트");
    writeFileSync(join(work, "result.md"), "방금 만든 것");
    mkdirSync(join(work, "묶음"));
    const q = (path: string) => `"${path}"`;
    const allowed = [
      `cp result.md ${q(join(inbox, "result.md"))}`,
      `cp result.md ${q(inbox)}/`,
      `cp result.md ${q(inbox)}`,
      `cp -r 묶음 ${q(inbox)}/`,
      `mv result.md ${q(join(inbox, "moved.md"))}`,
      `mkdir -p ${q(inbox)} && cp result.md ${q(join(inbox, "result.md"))}`,
      `mkdir -p ${q(join(vault, "새 폴더/하위"))}`,
      `echo 안녕 > ${q(join(inbox, "hello.md"))}`,
      `cat result.md >> link-to-vault/appended-new.md`,
      `printf x | tee ${q(join(vault, "t.md"))}`,
      `cat ${q(join(inbox, "old.md"))}`,
    ];
    for (const command of allowed) expect(guardDecision("Bash", { command }, work, [vault], "add"), command).toBeNull();
    const denied = [
      `echo 덮어쓰기 > ${q(join(inbox, "old.md"))}`,
      `cat x >> ${q(join(inbox, "old.md"))}`,
      `cp result.md ${q(join(inbox, "old.md"))}`,
      `cp ${q(join(work, "old.md"))} ${q(inbox)}/`,
      `mv ${q(join(inbox, "old.md"))} ./old.md`,
      `mv ${q(join(inbox, "old.md"))} ${q(join(inbox, "renamed.md"))}`,
      `rm ${q(join(inbox, "old.md"))}`,
      `rm -rf ${q(inbox)}`,
      `sed -i 's/a/b/' ${q(join(inbox, "old.md"))}`,
      `touch ${q(join(inbox, "old.md"))}`,
      `rsync -a 묶음/ ${q(inbox)}/`,
      `git -C ${q(vault)} commit -am x`,
      `tar -xf a.tar -C ${q(inbox)}`,
    ];
    for (const command of denied) expect(guardDecision("Bash", { command }, work, [vault], "add"), command).toContain("이미 있는 노트");
    // What the commands write, with how (the paths are the ones `shellWrites` gave before).
    expect(shellWriteOps("echo a 2>/dev/null >out.txt && cp a b c/")).toEqual([{ target: "out.txt", kind: "create", program: ">" }, { target: "c/", kind: "create", program: "cp", sources: ["a", "b"] }]);
    expect(shellWriteOps("mv a b")).toEqual([{ target: "a", kind: "change", program: "mv" }, { target: "b", kind: "create", program: "mv", sources: ["a"] }]);
    expect(shellWrites("rm a && mkdir b && sed -i s/x/y/ c")).toEqual(["a", "b", "c"]);
  });

  // 0.6.4 security review, findings 1 and 2.
  it("a command that changes into the vault first is read from there (cd, pushd, a subshell)", () => {
    const { vault, work } = place();
    const inbox = join(vault, "01. Inbox");
    writeFileSync(join(inbox, "old.md"), "사람이 쓴 노트");
    const q = (path: string) => `"${path}"`;
    for (const policy of ["none", "add"] as const) {
      const denied = [
        `cd ${q(inbox)} && rm -f old.md`,
        `cd ${q(vault)}; sed -i 's/a/b/' "01. Inbox/old.md"`,
        `(cd link-to-vault && echo x > "01. Inbox/old.md")`,
        `pushd ${q(vault)} && touch "01. Inbox/old.md"`,
        `cd ${q(vault)} && cd "01. Inbox" && mv old.md gone.md`,
      ];
      for (const command of denied) expect(guardDecision("Bash", { command }, work, [vault], policy), `${policy}: ${command}`).not.toBeNull();
    }
    // Reading after a cd is still reading; back out of the vault is outside it; a new file after a cd is new.
    expect(guardDecision("Bash", { command: `cd ${q(vault)} && cat "01. Inbox/old.md"` }, work, [vault], "none")).toBeNull();
    expect(guardDecision("Bash", { command: `cd ${q(vault)} && cd .. && echo x > outside.md` }, work, [vault], "none")).toBeNull();
    expect(guardDecision("Bash", { command: `cd ${q(inbox)} && echo x > brand-new.md` }, work, [vault], "add")).toBeNull();
    expect(guardDecision("Bash", { command: `cd ${q(inbox)} && echo x > brand-new.md` }, work, [vault], "none")).toContain("읽기 전용");
  });

  it("새 파일만 refuses a destination the shell would expand, and sees a destination given by a flag", () => {
    const { vault, work } = place();
    const inbox = join(vault, "01. Inbox");
    writeFileSync(join(inbox, "old.md"), "사람이 쓴 노트");
    writeFileSync(join(work, "result.md"), "방금 만든 것");
    writeFileSync(join(work, "old.md"), "같은 이름");
    mkdirSync(join(work, "묶음"));
    const q = (path: string) => `"${path}"`;
    const denied = [
      // What the shell expands is not known here: it may name a note that is there.
      `echo x > ${inbox.replace(/ /g, "\\ ")}/ol*.md`,
      `echo x > "${inbox}/$NAME"`,
      `cp result.md ${inbox.replace(/ /g, "\\ ")}/{old,new}.md`,
      `echo x > "${inbox}/$(ls | head -1)"`,
      "echo x > " + q(inbox + "/`ls | head -1`"),
      // Into the folder itself, not under it: what is there is merged over.
      `cp -rT 묶음 ${q(inbox)}`,
      `cp -r --no-target-directory 묶음 ${q(inbox)}`,
      // The destination named by a flag, with a name that is there.
      `cp -t ${q(inbox)} old.md`,
      `mv --target-directory=${q(inbox)} old.md`,
      `install -t ${q(inbox)} old.md`,
    ];
    for (const command of denied) expect(guardDecision("Bash", { command }, work, [vault], "add"), command).toContain("이미 있는 노트");
    expect(guardDecision("Bash", { command: `cp -t ${q(inbox)} result.md` }, work, [vault], "add")).toBeNull();
    expect(guardDecision("Bash", { command: `mv --target-directory ${q(inbox)} result.md` }, work, [vault], "add")).toBeNull();
    // 읽기만: the flag's destination is a write into the vault like any other (it was not seen before 0.6.4).
    expect(guardDecision("Bash", { command: `cp -t ${q(inbox)} result.md` }, work, [vault], "none")).toContain("읽기 전용");
    expect(guardDecision("Bash", { command: `cp --target-directory=${q(inbox)} result.md` }, work, [vault], "none")).toContain("읽기 전용");
  });

  it("the card says what the vault setting lets an engine do", () => {
    expect(vaultLines("/v", "none").join("\n")).toContain("읽기 전용");
    expect(vaultLines("/v", "none")[1]).toContain("만들거나 고치거나 지우지 마세요");
    expect(vaultLines("/v", "add")[1]).toContain("사람이 시키면 볼트에 새 파일을 넣을 수 있습니다");
    expect(vaultLines("/v", "add")[1]).toContain("이미 있는 노트는 고치거나 지우거나 옮기지 마세요");
    expect(vaultLines("/v", "all")[1]).toContain("사람이 시켰을 때만");
    const card = contextCard({ title: "t", folders: [], cwd: "/w", vault: "/v", pinned: [], vaultWrite: "add" });
    expect(card).toContain("새 파일을 넣을 수 있습니다");
    expect(card).not.toContain("읽기 전용");
  });

  it("the hook follows the setting as it is now, not as it was when the conversation started", async () => {
    const { vault, work } = place();
    let policy: "none" | "add" | "all" = "none";
    const hook = claudeWriteGuard([vault], () => policy).hooks[0]!;
    const base = { session_id: "s", transcript_path: "/t", cwd: work, hook_event_name: "PreToolUse" as const, tool_use_id: "t1" };
    const signal = new AbortController().signal;
    const write = { ...base, tool_name: "Write", tool_input: { file_path: join(vault, "x.md"), content: "x" } } as never;
    expect(await hook(write, "t1", { signal })).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
    policy = "add";
    expect(await hook(write, "t1", { signal })).toEqual({});
  });

  it("answers as a PreToolUse hook: deny with the reason, nothing otherwise", async () => {
    const { vault, work } = place();
    const hook = claudeWriteGuard([vault]).hooks[0]!;
    const base = { session_id: "s", transcript_path: "/t", cwd: work, hook_event_name: "PreToolUse" as const, tool_use_id: "t1" };
    const signal = new AbortController().signal;
    const denied = await hook({ ...base, tool_name: "Write", tool_input: { file_path: join(vault, "x.md"), content: "x" } } as never, "t1", { signal });
    expect(denied).toMatchObject({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny" } });
    expect(await hook({ ...base, tool_name: "Write", tool_input: { file_path: join(work, "x.md"), content: "x" } } as never, "t1", { signal })).toEqual({});
  });

  it("keeps the vault out of Codex's writable roots, and says when full access cannot", () => {
    const { vault, work } = place();
    expect(codexSandbox("auto", work, [vault])).toEqual({ mode: null, excludeTmp: true, protected: true });
    expect(codexSandbox("ask", join(vault, "01. Inbox"), [vault]).mode).toBe("read-only");
    expect(codexSandbox("full", work, [vault]).protected).toBe(false);
    expect(codexSandbox("auto", work, [])).toEqual({ mode: null, excludeTmp: false, protected: true });
  });
});
