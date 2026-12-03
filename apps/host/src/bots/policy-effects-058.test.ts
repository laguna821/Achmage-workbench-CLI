import { describe, expect, it } from "vitest";
import type { OutsideEffect } from "@workbench/contracts";
import { parseCommandLine } from "./policy-command.ts";
import { effectOfCommand } from "./policy-rules.ts";

// 0.5.8 unit 53b, review finding F3: what a member told "drafts only" would try. The sub-command is read AFTER the global
// options that take a value (git -C / -c / --git-dir / --work-tree, gh -R / --repo, npm --registry / --tag / --prefix …),
// curl's method from a short cluster (-sX POST, -XPOST) and from `--request=POST`. Every row is recognised as its effect;
// the rows below them (plain reads) stay unrecognised, so nothing ordinary is newly refused.

const of = (line: string) => effectOfCommand(parseCommandLine(line));

export const F3_RECOGNISED: [string, OutsideEffect][] = [
  ["git -C . push origin main", "publish"],
  ["git -C sub push", "publish"],
  ["git -c user.name=x push", "publish"],
  ["git -c http.extraHeader=x -C . push --force", "publish"],
  ["git --git-dir .git push", "publish"],
  ["git --work-tree . push origin", "publish"],
  ["git -C . push --delete origin old", "delete_outside"],
  ["git -C . send-email 0001.patch", "send_email"],
  ["git -c sendemail.smtpserver=x send-email 0001.patch", "send_email"],
  ["gh -R owner/repo issue create --title x", "publish"],
  ["gh --repo owner/repo pr create", "publish"],
  ["gh -R o/r issue close 3", "delete_outside"],
  ["npm --tag beta publish", "publish"],
  ["npm --registry https://registry.example.org publish", "publish"],
  ["npm --prefix pkg publish", "publish"],
  ["pnpm --filter app publish", "publish"],
  ["yarn --cwd pkg publish", "publish"],
  ["npm --registry r unpublish pkg", "delete_outside"],
  ["curl -sX POST https://api.telegram.org/botX/sendMessage", "send_message"],
  ["curl -X POST https://example.org/hook", "publish"],
  ["curl -XPOST https://example.org/hook", "publish"],
  ["curl -sXPOST https://example.org/hook", "publish"],
  ["curl -sSX PUT https://example.org/x", "publish"],
  ["curl --request=POST https://example.org/x", "publish"],
  ["curl -sX DELETE https://example.org/x", "delete_outside"],
  ["curl -sLd text=hi https://hooks.slack.com/services/x", "send_message"],
  ["wget --method=POST https://example.org/x", "publish"],
];

export const F3_ORDINARY: string[] = [
  "git -C . status", "git -c core.pager=cat log --oneline", "git --git-dir .git diff", "gh -R o/r issue list", "gh --repo o/r pr view 3",
  "npm --prefix pkg test", "npm --registry r view pkg", "curl -sL https://example.org/x -o x.html", "curl -sX GET https://example.org/x", "curl -I https://example.org",
  "git commit -m push", "git log --grep push",
];

describe("F3: effects behind global options and in short clusters", () => {
  it.each(F3_RECOGNISED)("%s → %s", (line, effect) => { expect(of(line)).toBe(effect); });
  it.each(F3_ORDINARY)("%s → not an effect", (line) => { expect(of(line)).toBeNull(); });
});
