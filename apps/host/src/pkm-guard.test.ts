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

  // Owner (2026-12-16): being stopped must not be a dead end — "보강을 할거면 보호 해제도 할수있게".
  it("a refusal says where the person can lift the protection", () => {
    const { vault, work } = place();
    const note = join(vault, "01. Inbox", "old.md");
    writeFileSync(note, "사람이 쓴 노트");
    for (const [tool, input] of [["Write", { file_path: note }], ["Bash", { command: `rm "${note}"` }]] as const) {
      const readOnly = guardDecision(tool, input, work, [vault], "none")!, addOnly = guardDecision(tool, input, work, [vault], "add")!;
      expect(readOnly, tool).toContain("「AI가 볼트에 쓰기」");
      expect(readOnly, tool).toContain("「새 파일만」이나 「모두」");
      expect(addOnly, tool).toContain("「AI가 볼트에 쓰기」를 「모두」로");
    }
    // With the protection lifted nothing is refused.
    expect(guardDecision("Bash", { command: `rm "${note}"` }, work, [vault], "all")).toBeNull();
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

// 0.6.4 second security review: the guard is the last line of defence for the person's notes (a new conversation has
// full access), and ordinary shell syntax went past it. The vault is under the (test) home folder as
// ~/Dropbox/Vault; the work folder holds a link `v` to it, so `v/note.md` is the person's note.
describe("write guard: what the shell does before the command runs", () => {
  const saved = process.env.HOME;
  afterEach(() => { process.env.HOME = saved; });
  function home() {
    const dir = mkdtempSync(join(tmpdir(), "wb-guard-home-"));
    dirs.push(dir);
    const vault = join(dir, "home", "Dropbox", "Vault");
    const work = join(dir, "work");
    mkdirSync(join(vault, "01. Inbox"), { recursive: true });
    mkdirSync(join(work, "src"), { recursive: true });
    writeFileSync(join(vault, "note.md"), "사람이 쓴 노트");
    writeFileSync(join(vault, "01. Inbox", "old.md"), "사람이 쓴 노트");
    symlinkSync(vault, join(work, "v"));
    process.env.HOME = join(dir, "home");
    return { vault, work };
  }

  it("refuses every way of writing to a note the review found, under 읽기만 and 새 파일만", () => {
    const { vault, work } = home();
    const bypasses = [
      // `>|` is one redirection, not a pipe.
      "echo x >| v/note.md",
      // A destination written through a variable, `$HOME`, an earlier assignment or an ANSI-C quote.
      'cat > "$HOME/Dropbox/Vault/note.md" <<EOF\nhello\nEOF',
      'rm "${HOME}/Dropbox/Vault/note.md"',
      `V=${vault}; echo x > $V/note.md`,
      `V=${vault} && echo x > "$V/note.md"`,
      `export V=${vault}; rm "$V/note.md"`,
      `V=${vault}\nrm "$V/note.md"`,
      `rm $'${vault}/note.md'`,
      "rm $'v/note.md'",
      "rm $'v/\\x6eote.md'",
      // A folder given by a variable or by history.
      `X=${vault}; cd "$X" && echo x > note.md`,
      'cat v/note.md; cd "$X" && echo x > note.md',
      `cd ${vault} && cd /tmp && cd - && rm note.md`,
      `cd ${vault} && cd "$OLDPWD" && rm note.md`,
      // Shell keywords in front of the command.
      "if true; then rm v/note.md; fi",
      "if true\nthen rm v/note.md\nfi",
      "! rm v/note.md",
      "for f in a; do rm v/note.md; done",
      "while true; do rm v/note.md; break; done",
      "until false; do rm v/note.md; done",
      "{ rm v/note.md; }",
      "time rm v/note.md",
      "time -p rm v/note.md",
      // Wrappers.
      "env -i rm v/note.md",
      "env -u PATH LANG=C rm v/note.md",
      "time rm v/note.md",
      "timeout 5 rm v/note.md",
      "timeout -s KILL 5 rm v/note.md",
      "nice -n 5 rm v/note.md",
      "nice rm v/note.md",
      "nohup rm v/note.md",
      "command rm v/note.md",
      "exec rm v/note.md",
      "stdbuf -o0 rm v/note.md",
      "ionice -c 3 rm v/note.md",
      "sudo -u me rm v/note.md",
      "echo v/note.md | xargs rm",
      "ls v/note.md | xargs -I{} rm {}",
      "find v -name '*.md' -print0 | xargs -0 rm",
      "sh -c 'rm v/note.md'",
      'bash -c "rm v/note.md"',
      "bash -lc 'echo x > v/note.md'",
      "zsh -c 'rm v/note.md'",
      "dash -c 'rm v/note.md'",
      "eval 'rm v/note.md'",
      "eval rm v/note.md",
      // A write inside a substitution.
      "echo $(rm v/note.md)",
      "echo `rm v/note.md`",
      'echo "$(rm v/note.md)"',
      // find.
      "find v -delete",
      "find v -name '*.md' -exec rm {} +",
      "find v -name '*.md' -exec sed -i 's/a/b/' {} \\;",
      `find ${vault} -type f -execdir rm {} \\;`,
    ];
    for (const policy of ["none", "add"] as const) {
      for (const command of bypasses) expect(guardDecision("Bash", { command }, work, [vault], policy), `${policy}: ${JSON.stringify(command)}`).not.toBeNull();
    }
  });

  it("lets ordinary commands with variables, wrappers and keywords go when they do not write to the vault", () => {
    const { vault, work } = home();
    const allowed = [
      'rm "$BUILD_DIR/x.o"',
      'echo x > "$TMPDIR/a"',
      "for f in src/*.ts; do sed -i 's/a/b/' \"$f\"; done",
      'cd "$X" && rm note.md',
      "V=out; echo x > $V/a.txt",
      "rm build/*.o",
      "timeout 5 cat v/note.md",
      "env LANG=C grep -r x v",
      "nice -n 5 rg 수업 v > results.txt",
      "find v -name '*.md'",
      "find v -name '*.md' -exec cat {} \\;",
      "bash -c 'cat v/note.md'",
      "echo $(cat v/note.md) > out.txt",
      "cat v/note.md | wc -l > count.txt",
      "if test -f v/note.md; then cat v/note.md; fi",
      "xargs -a list.txt cat",
      // A here-document's body is text, not commands; a quoted one is not even expanded.
      "cat > out.md <<EOF\nrm v/note.md\necho x > v/note.md\nEOF",
      "cat <<'EOF' > out.md\n$(rm v/note.md)\nEOF",
      // Quoted text and comments are not commands.
      'echo "a > v/note.md"',
      "echo 'rm v/note.md; echo x >| v/note.md'",
      "git commit -m 'rm v/note.md'",
      "echo x # > v/note.md",
    ];
    for (const policy of ["none", "add"] as const) {
      for (const command of allowed) expect(guardDecision("Bash", { command }, work, [vault], policy), `${policy}: ${JSON.stringify(command)}`).toBeNull();
    }
    // 새 파일만: a new note through `$HOME`, a wrapper or a nested shell is still a new note.
    for (const command of ['echo x > "$HOME/Dropbox/Vault/new.md"', "sh -c 'echo x > v/new.md'", "timeout 5 cp src/a.md v/", "if true; then touch v/brand-new.md; fi"]) {
      expect(guardDecision("Bash", { command }, work, [vault], "add"), command).toBeNull();
      expect(guardDecision("Bash", { command }, work, [vault], "none"), command).toContain("읽기 전용");
    }
    // 모두: nothing of the vault is guarded.
    expect(guardDecision("Bash", { command: "find v -delete" }, work, [vault], "all")).toBeNull();
  });

  // Our own attempts to break the reader the way the review broke the last one.
  it("holds against quoting, nesting, mixed wrappers and keywords, and every kind of separator", () => {
    const { vault, work } = home();
    const spaced = join(vault, "01. Inbox");
    const refused = [
      // Quoting and escapes.
      `rm "v"/'note.md'`, "rm v\\/note.md", 'rm v/no"te".md', "rm $'v\\x2fnote.md'", "rm \\\n  v/note.md", "IFS=/; rm v${IFS}note.md",
      `V="${spaced}"; rm "$V/old.md"`, "rm ~+/v/note.md", "rm v/../v/note.md",
      // Nesting two levels and more.
      `bash -c "sh -c 'rm v/note.md'"`, `eval "bash -c 'rm v/note.md'"`, "echo $(echo $(rm v/note.md))", "bash -c 'echo $(rm v/note.md)'",
      'eval "$(echo rm v/note.md)"', "$(echo rm) v/note.md", '"$TOOL" v/note.md',
      // Mixed wrappers and keywords.
      "if true; then sudo -u me timeout 5 nice -n 1 env -i rm v/note.md; fi",
      "while :; do command nohup stdbuf -oL ionice -c3 rm v/note.md; done",
      "sudo -iu me rm v/note.md", "xargs -0n1 rm <<< v/note.md", "env -C v rm note.md", "env -S 'rm v/note.md'",
      "su -c 'rm v/note.md' me", "watch -n 1 rm v/note.md", "flock /tmp/l rm v/note.md", "flock /tmp/l -c 'rm v/note.md'", "busybox rm v/note.md",
      "case x in x) rm v/note.md;; esac", "f() { rm v/note.md; }; f", "xargs -I % sh -c 'rm %' < list.txt; ls v",
      // `;`, `&&`, `||`, new lines, subshells, background.
      "cd v\nrm note.md", "cd v; rm note.md", "cd v || exit; rm note.md", "(cd /tmp); rm v/note.md", "true & rm v/note.md", "cd v && pushd /tmp && popd && rm note.md",
      // Redirection forms.
      ": > v/note.md", "> v/note.md", "echo x 1>|v/note.md", "echo x &>>v/note.md", "exec 3<>v/note.md", "cat < v/note.md > v/note.md", "tee >(cat > v/note.md) < /dev/null",
      // Here-documents: the body is text, but a shell reading it runs it, and what comes after it is a command.
      "cat <<EOF > out.md\nbody\nEOF\nrm v/note.md", "bash <<'EOF'\nrm v/note.md\nEOF", "sh -s <<EOF\nrm v/note.md\nEOF", "bash <<< 'rm v/note.md'",
      "echo x #\nrm v/note.md", "cat <<EOF\n$(rm v/note.md)\nEOF",
      // Patterns.
      "rm v/note.m?", "rm */note.md", "rm {v,x}/note.md", "sed -i 's/a/b/' */*.md",
      // Programs that write.
      "rsync --remove-source-files v/note.md out/", "find -L . -name '*.md' -delete", "find v -exec mv {} /tmp \\;", "find v -execdir sh -c 'echo > \"$1\"' _ {} \\;",
      "gzip v/note.md", "git -C v checkout -- .", "cd v && git checkout -- .", "source <(echo rm v/note.md)",
    ];
    for (const policy of ["none", "add"] as const) {
      for (const command of refused) expect(guardDecision("Bash", { command }, work, [vault], policy), `${policy}: ${JSON.stringify(command)}`).not.toBeNull();
    }
    const allowed = [
      "(cd v && ls) && echo x > note.md",
      "cd v && cd .. && rm note.md",
      "pushd v && popd && rm note.md",
      "find . -name '*.md' -delete",
      "rm *.o",
      "command -v rm",
      "bash --version",
      "cat <<'EOF' | bash -n\necho ok\nEOF",
      "echo 'cd v; rm note.md'",
      "printf '%s\\n' '> v/note.md' > out.txt",
      "if [ -f v/note.md ]; then echo found > out.txt; fi",
    ];
    for (const policy of ["none", "add"] as const) {
      for (const command of allowed) expect(guardDecision("Bash", { command }, work, [vault], policy), `${policy}: ${JSON.stringify(command)}`).toBeNull();
    }
  });

  it("the reader's view of a line", () => {
    home();
    expect(shellWriteOps("echo x >| out.txt")).toEqual([{ target: "out.txt", kind: "create", program: ">" }]);
    expect(shellWriteOps('cat > "$HOME/a.md" <<EOF\nrm b.md\nEOF')).toEqual([{ target: `${process.env.HOME}/a.md`, kind: "create", program: ">", expanded: true }]);
    expect(shellWriteOps("V=x; rm $V/a")).toEqual([{ target: "x/a", kind: "change", program: "rm", expanded: true }]);
    expect(shellWriteOps("V=x; V=y; rm $V/a")).toEqual([{ target: "$V/a", kind: "change", program: "rm" }]);
    expect(shellWriteOps("cd a && rm b")).toEqual([{ target: "b", kind: "change", program: "rm", dir: "a" }]);
    expect(shellWriteOps("cd a; rm b").map((op) => op.dir)).toEqual([undefined, "a"]);
    expect(shellWriteOps("echo a | xargs rm")).toEqual([{ target: "$(stdin)", kind: "change", program: "rm" }]);
    expect(shellWriteOps("find a b -delete").map((op) => op.target)).toEqual(["a", "b"]);
  });
});
