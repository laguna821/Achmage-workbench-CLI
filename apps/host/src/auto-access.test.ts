import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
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
