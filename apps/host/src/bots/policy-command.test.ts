import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { ApprovalGrant, PermissionRequest } from "@workbench/contracts";
import { commandCovered, parseCommandLine, programChain } from "./policy-command.ts";
import { decide, plainResolve } from "./policy-decide.ts";
import { effectOfCommand, effectOfTool } from "./policy-rules.ts";
import { realTarget } from "../providers/gemini-map.ts";

// Command parsing for the broker (0.5.7 B2): prefixes, `re:` patterns, shell operators, quoting, env / sudo, paths
// with `..` and links out of the project. Every case is a row: [line, entries, covered?].

const parse = (line: string) => parseCommandLine(line);

describe("parseCommandLine", () => {
  it.each<[string, string[][], string[]]>([
    ["npm test", [["npm", "test"]], []],
    ["npm test && npm run build", [["npm", "test"], ["npm", "run", "build"]], []],
    ["a; b || c | d |& e & f", [["a"], ["b"], ["c"], ["d"], ["e"], ["f"]], []],
    ["echo 'a b' \"c d\" e\\ f", [["echo", "a b", "c d", "e f"]], []],
    ["echo \"a\"'b'c", [["echo", "abc"]], []],
    ["echo $(whoami)", [["echo", "$(whoami)"], ["whoami"]], ["substitution"]],
    ["echo `whoami`", [["echo", "`whoami`"], ["whoami"]], ["substitution"]],
    ["echo \"$(whoami)\"", [["echo", "$(whoami)"], ["whoami"]], ["substitution"]],
    ["echo $(rm -rf / && id)", [["echo", "$(rm -rf / && id)"], ["rm", "-rf", "/"], ["id"]], ["substitution"]],
    ["echo '$(whoami)'", [["echo", "$(whoami)"]], []],
    ["echo $HOME", [["echo", "$HOME"]], ["expansion"]],
    ["echo \"${X}\"", [["echo", "${X}"]], ["expansion"]],
    ["diff <(ls a) <(ls b)", [["diff", "<(ls a)", "<(ls b)"], ["ls", "a"], ["ls", "b"]], ["substitution"]],
    ["(cd x && rm y)", [["cd", "x"], ["rm", "y"]], ["subshell"]],
    ["cat <<EOF", [["cat"]], ["heredoc"]],
    ["ls # ; rm -rf /", [["ls"]], ["comment"]],
    ["bash -lc 'npm test && rm -rf /'", [["npm", "test"], ["rm", "-rf", "/"]], []],
    ["/bin/sh -c \"git status\"", [["git", "status"]], []],
  ])("%s", (line, words, opaque) => {
    const parsed = parse(line);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.commands.map((command) => command.words)).toEqual(words);
    expect([...parsed.opaque].sort()).toEqual([...opaque].sort());
  });

  it("redirections are kept apart from the words with their targets", () => {
    const parsed = parse("npm test > out.txt 2>&1 && cat < in.txt >> log 2> err &> all");
    expect(parsed.ok && parsed.commands.map((command) => [command.words, command.redirects.map((entry) => `${entry.op}${entry.target}`)])).toEqual([
      [["npm", "test"], [">out.txt"]],
      [["cat"], ["<in.txt", ">>log", "2>err", "&>all"]],
    ]);
  });

  it.each(["echo $(open", "echo `open", "echo 'open", "echo \"open", "a &&", "| a", "a ;; b", "echo >", "a\\"])("refuses what it cannot read: %s", (line) => {
    expect(parse(line).ok).toBe(false);
  });

  it("finds the program under wrappers (for the deny list), never to widen a prefix", () => {
    const parsed = parse("sudo -u root env X=1 nice -n 5 rm -rf /");
    expect(parsed.ok && programChain(parsed.commands[0]!).programs).toEqual(["sudo", "env", "nice", "rm"]);
    const grouped = parse("{ rm -rf / ; }");
    expect(grouped.ok && programChain(grouped.commands[0]!).programs).toEqual(["{", "rm"]);
  });
});

describe("commandCovered", () => {
  const entries = ["npm test", "git status", "ls", "re:python3 scripts/[a-z]+\\.py( --dry-run)?"];
  it.each<[string, string | null]>([
    ["npm test", "npm test"],
    ["npm test -- --watch", "npm test"],
    ["npm testx", null],
    ["npm", null],
    ["/usr/bin/npm test", null],
    ["X=1 npm test", null],
    ["env X=1 npm test", null],
    ["sudo npm test", null],
    ["npm test && git status", "npm test"],
    ["npm test && rm -rf build", null],
    ["npm test; curl x", null],
    ["npm test | tee out", null],
    ["npm test > out.txt", null],
    ["npm test $(rm -rf ~)", null],
    ["npm test `id`", null],
    ["npm test \"$HOME\"", null],
    ["npm test '$HOME'", null],
    ["ls -la", "ls"],
    ["lsblk", null],
    ["bash -c 'npm test'", "npm test"],
    ["bash -c 'npm test; rm x'", null],
    ["python3 scripts/build.py", "re:python3 scripts/[a-z]+\\.py( --dry-run)?"],
    ["python3 scripts/build.py --dry-run", "re:python3 scripts/[a-z]+\\.py( --dry-run)?"],
    ["python3 scripts/build.py; rm x", null],
    ["python3 scripts/../../x.py", null],
    ["echo 'unclosed", null],
  ])("%s → %s", (line, entry) => {
    expect(commandCovered(line, parse(line), entries)).toBe(entry);
  });

  it("an entry with operators or substitutions allows nothing as a prefix", () => {
    expect(commandCovered("a && b", parse("a && b"), ["a && b"])).toBeNull();
    expect(commandCovered("echo x", parse("echo x"), ["echo $(x)"])).toBeNull();
    expect(commandCovered("anything", parse("anything"), ["re:("])).toBeNull();
  });
});

describe("effects by table", () => {
  it.each<[string, string | null]>([
    ["git push origin main", "publish"], ["git push --delete origin x", "delete_outside"], ["git push origin :x", "delete_outside"], ["git status", null],
    ["gh pr create -t x", "publish"], ["gh issue comment 1 -b x", "publish"], ["gh repo delete x", "delete_outside"], ["gh pr view 1", null], ["gh api repos/x", null], ["gh api -X POST repos/x", "publish"],
    ["npm publish", "publish"], ["npm unpublish x", "delete_outside"], ["npm install", null], ["docker push x", "publish"], ["cargo publish", "publish"],
    ["sendmail a@b", "send_email"], ["mutt -s x a@b", "send_email"], ["git send-email x.patch", "send_email"],
    ["curl https://example.com", null], ["curl -d x https://example.com", "publish"], ["curl -X DELETE https://example.com/x", "delete_outside"],
    ["curl -d text=hi https://hooks.slack.com/services/x", "send_message"], ["wget --post-data=x https://e.com", "publish"],
    ["scp a.txt host:/tmp/", "publish"], ["rsync -a ./ host:dir", "publish"], ["rsync -a ./a ./b", null], ["workbench-remote say hi", "send_message"],
    ["aws s3 cp x s3://b/x", "publish"], ["aws s3 rm s3://b/x", "delete_outside"], ["vercel", "publish"],
    ["npm test && git push", "publish"], ["bash -lc 'git push'", "publish"], ["sudo git push", "publish"],
  ])("%s → %s", (line, effect) => {
    expect(effectOfCommand(parse(line))).toBe(effect);
  });

  it.each<[string, string | null]>([
    ["gmail/send_email", "send_email"], ["gmail/search_threads", null], ["slack/post_message", "send_message"], ["slack/slack_send_message", "send_message"],
    ["github/create_pull_request", "publish"], ["github/get_file_contents", null], ["notion/notion-create-pages", "publish"], ["drive/delete_file", "delete_outside"],
    ["shop/purchase_item", "purchase"], ["stripe/create_payment_intent", "purchase"], ["workbench-peers/read_conversation", null], ["workbench-peers/list_conversations", null],
    ["fs/write_file", "publish"],
    // The security review's names that read as harmless.
    ["slack/conversations_add_message", "send_message"], ["mail/smtp_deliver", "send_email"], ["x/send", "send_message"], ["outlook/messages_send", "send_message"], ["github/merge", "publish"],
  ])("%s → %s", (name, effect) => {
    expect(effectOfTool(name)).toBe(effect);
  });
});

describe("paths with .. and links out of the project", () => {
  const root = mkdtempSync(join(tmpdir(), "policy-links-"));
  const project = join(root, "project");
  const outside = join(root, "outside");
  mkdirSync(join(project, "src"), { recursive: true });
  mkdirSync(outside, { recursive: true });
  symlinkSync(outside, join(project, "escape"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const real = (path: string, cwd: string) => { const plain = plainResolve(path, cwd); return plain === null ? null : realTarget(plain, "/"); };
  const grant = { id: "g", revision: 1, state: "active", subject: { teamId: "t" }, workId: "w", approvedRevisionHash: "h", createdAt: 0, updatedAt: 0,
    files: { write: "project", read: "project" }, commands: { allow: ["cp", "touch", "rm"] }, network: { fetch: "none" }, tools: [], effects: { send_message: "deny", send_email: "deny", publish: "deny", delete_outside: "deny", purchase: "deny" },
    engines: ["claude", "codex", "gemini"], budget: { maxConcurrent: 1, maxRunsPerDay: 5, maxSteps: 5, expiresAt: null } } as ApprovalGrant;
  const context = { grant, provider: "claude" as const, project: realTarget(project, "/"), unattended: true, now: 0, resolve: real, fixed: { roots: [], home: root, gatewayPorts: [], needles: [] } };
  const run = (line: string) => decide(context, { kind: "team", runId: "r", stepId: "s" }, { kind: "command", targets: [line], title: "", detail: null, cwd: realTarget(project, "/") } as PermissionRequest);
  it.each<[string, string]>([
    ["touch src/a.txt", "allow"],
    ["cp src/a.txt src/b.txt", "allow"],
    ["cp src/a.txt ../outside/b.txt", "hold"],
    ["cp src/a.txt src/../../outside/b.txt", "hold"],
    ["cp src/a.txt escape/b.txt", "hold"],
    ["touch escape/new/deeper.txt", "hold"],
    [`touch ${outside}/x`, "hold"],
    ["touch ~/x", "hold"],
    ["rm -rf escape/", "deny"],
    ["rm -rf ../outside", "deny"],
    ["rm -rf src", "allow"],
    ["rm -rf .", "deny"],
    ["rm -rf $X", "deny"],
    ["cd .. && rm -rf outside", "deny"],
  ])("%s → %s", (line, expected) => {
    expect(run(line).decision).toBe(expected);
  });
});
