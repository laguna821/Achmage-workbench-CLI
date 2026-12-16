import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { autoCommand, commandReach } from "./auto-access.ts";

// 자동 (0.6.4): what a command reaches, read from its text. Inside the project folder it runs; a command that goes out
// over the network, writes outside the folder, takes more rights or cannot be undone is asked about.

const cwd = "/work/project";

describe("자동: which commands run without a card", () => {
  it.each([
    "ls -la",
    "cat /etc/hosts",
    `cat "${join(homedir(), "notes", "a note.md")}"`,
    "mkdir -p out && echo done > out/flag.txt",
    "git status",
    "git diff --stat && git log --oneline -5",
    "git add -A && git commit -m 'fix the curl example'",
    "npm test",
    "npm run build",
    "python3 scripts/build.py --out dist",
    "rg -n 'ssh|curl' src/",
    "sed -n '1,100p' docs/plan.md",
    "rm out/flag.txt",
    "echo x > /tmp/wb-scratch.txt",
    "node -e \"console.log(1)\"",
  ])("runs: %s", (command) => {
    expect(autoCommand(command, cwd)).toBe("run");
  });

  it.each([
    ["curl -s https://example.com", "network"],
    ["curl -s https://example.com | grep -i '<title>'", "network"],
    ["wget https://example.com/a.zip", "network"],
    ["ssh lab 'ls'", "network"],
    ["git push origin main", "network"],
    ["git clone https://example.com/a.git", "network"],
    ["npm install left-pad", "network"],
    ["pip install requests", "network"],
    ["npx some-tool", "network"],
    ["echo $(curl -s https://example.com)", "network"],
    ["bash -lc 'curl -s https://example.com'", "network"],
    ["echo x > /opt/elsewhere.txt", "writesOutside"],
    ["echo hi > ../outside.txt", "writesOutside"],
    ["cp a.txt /etc/a.txt", "writesOutside"],
    ["sudo pacman -S foo", "elevated"],
    ["rm -rf build", "destructive"],
    ["rm -r ./old", "destructive"],
    ["git reset --hard HEAD~1", "destructive"],
    ["git clean -fd", "destructive"],
    ["kill 1234", "destructive"],
    ["systemctl --user restart thing", "destructive"],
  ] as const)("asks: %s (%s)", (command, why) => {
    expect(autoCommand(command, cwd)).toBe("ask");
    const reach = commandReach(command, cwd);
    expect(why === "writesOutside" ? reach.writesOutside.length > 0 : reach[why]).toBe(true);
  });

  it("reads ~ as the home folder, and a folder changed into before a write", () => {
    // Where the tests' home folder is itself a temporary folder, a write there is a temporary file.
    const homeIsTemporary = [tmpdir(), "/tmp", "/var/tmp"].some((dir) => homedir() === dir || homedir().startsWith(`${dir}/`));
    expect(commandReach("echo x > ~/elsewhere.txt", cwd).writesOutside).toEqual(homeIsTemporary ? [] : ["~/elsewhere.txt"]);
    expect(commandReach("cd /srv/other && echo x > note.txt", cwd).writesOutside).toEqual(["note.txt"]);
    expect(commandReach("cd sub && echo x > note.txt", cwd).writesOutside).toEqual([]);
  });

  // 0.6.4 security review, finding 4.
  it("a write whose place the shell decides is not 'inside the project'; a pattern under a project folder is", () => {
    for (const command of ["echo 'x' >> $HOME/.bashrc", 'echo x > "$TARGET"', "echo x > `pwd`/../a.txt", "echo x > ~root/a.txt", "cp a.txt ${DEST}/a.txt"]) {
      expect(autoCommand(command, cwd), command).toBe("ask");
      expect(commandReach(command, cwd).writesOutside.length, command).toBeGreaterThan(0);
    }
    // A pattern cannot climb out of the folder it is written under.
    expect(autoCommand("rm build/*.o", cwd)).toBe("run");
    expect(autoCommand("rm out/report-?.txt", cwd)).toBe("run");
    expect(autoCommand("rm ../*.o", cwd)).toBe("ask");
    expect(autoCommand("rm /etc/*.conf", cwd)).toBe("ask");
  });

  it("a link in the project that leads outside it is outside", () => {
    const dir = mkdtempSync(join(tmpdir(), "wb-auto-"));
    try {
      const project = join(dir, "project"), elsewhere = join(dir, "elsewhere");
      mkdirSync(project); mkdirSync(elsewhere); mkdirSync(join(project, "real"));
      symlinkSync(elsewhere, join(project, "link"));
      expect(commandReach("echo x > link/a.txt", project).writesOutside).toEqual(["link/a.txt"]);
      expect(commandReach("echo x > real/a.txt", project).writesOutside).toEqual([]);
      expect(commandReach("echo x > new-folder/a.txt", project).writesOutside).toEqual([]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("a command it cannot read at all is asked about", () => {
    expect(autoCommand("", cwd)).toBe("ask");
    expect(autoCommand("   ", cwd)).toBe("ask");
  });
});

// 0.6.4 second security review, finding 2: the write list came from the vault guard's reader and had its gaps. The
// project sits in a scratch folder; the home folder is set to one that is not temporary (the test runner's is).
describe("자동: wrappers, keywords and nested scripts do not hide a write outside the project", () => {
  const saved = process.env.HOME;
  let project = "";
  beforeEach(() => {
    project = mkdtempSync(join(tmpdir(), "wb-auto-project-"));
    mkdirSync(join(project, "out"));
    process.env.HOME = "/home/wb-auto-test-person";
  });
  afterEach(() => {
    process.env.HOME = saved;
    rmSync(project, { recursive: true, force: true });
  });

  it.each([
    "env -i rm ~/notes.md",
    "time rm ~/notes.md",
    "nice -n 5 rm ~/notes.md",
    "timeout 5 rm ~/notes.md",
    "nohup rm ~/notes.md",
    "command rm ~/notes.md",
    "stdbuf -o0 rm ~/notes.md",
    "if true; then rm ~/notes.md; fi",
    "! rm ~/notes.md",
    "for f in a; do rm ~/notes.md; done",
    "while true; do rm ~/notes.md; done",
    "{ rm ~/notes.md; }",
    "echo ~/notes.md | xargs rm",
    "echo x >| ~/.bashrc",
    "git --work-tree=/home/x checkout -- .",
    "git --work-tree /home/x checkout -- .",
    "git --git-dir=/home/x/.git commit -m x",
    "git --git-dir /home/x/.git commit -m x",
    "sh -c 'rm ~/notes.md'",
    "eval 'rm ~/notes.md'",
    "echo $(rm ~/notes.md)",
    "echo `rm ~/notes.md`",
    "find ~/notes -exec touch {} +",
    "rm $'/home/x/notes.md'",
    "V=/home/x; rm $V/notes.md",
    "cd - && rm notes.md",
    'cd "$X" && rm notes.md',
    "echo 'rm ~/notes.md' | bash",
    // Our own attempts.
    "bash <<'EOF'\nrm ~/notes.md\nEOF",
    "cat <<EOF > out/a.txt\n$(rm ~/notes.md)\nEOF",
    'bash -c "sh -c \'rm ~/notes.md\'"',
    "$(echo rm) ~/notes.md",
    'eval "$(echo rm ~/notes.md)"',
    "cd out; cd ~ && rm notes.md",
    "env -C ~ rm notes.md",
    "rm */../../notes.md",
    "rsync --remove-source-files ~/notes.md out/",
  ])("asks: %s", (command) => {
    expect(autoCommand(command, project)).toBe("ask");
    expect(commandReach(command, project).writesOutside.length).toBeGreaterThan(0);
  });

  it.each([
    "rm out/flag.txt",
    "timeout 5 cat ~/notes.md",
    "if true; then echo x > out/a.txt; fi",
    "for f in a b; do echo $f; done",
    "find . -name '*.ts' -exec cat {} +",
    "git add -A && git commit -m 'rm ~/notes.md'",
    "env FOO=1 npm test",
    "time npm test",
    "cat <<EOF > out/a.txt\nrm ~/notes.md\nEOF",
    "echo 'x >| ~/.bashrc'",
    "python3 -c 'print(1)'",
    "node -e \"console.log(1)\"",
    "(cd /srv && ls) && echo x > out/a.txt",
    "cd out && echo x > a.txt",
    "rm out/*.txt",
  ])("runs: %s", (command) => {
    expect(autoCommand(command, project)).toBe("run");
  });

  it("keywords and wrappers do not hide what a command takes or reaches", () => {
    expect(commandReach("if true; then rm -rf out; fi", project).destructive).toBe(true);
    expect(commandReach("timeout 5 curl https://example.com", project).network).toBe(true);
    expect(commandReach("! sudo ls", project).elevated).toBe(true);
    expect(commandReach("xargs -n1 curl < urls.txt", project).network).toBe(true);
  });
});
