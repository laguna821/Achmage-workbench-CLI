// What stays forbidden after Google's Antigravity terms § 6 of 2026-12-01 (ux/backlog-057.md § 4.4): Workbench never
// uses agy's sign-in or tokens itself — (a) of the terms. No source of the app names agy's (or the Gemini CLI's)
// credential files, its keyring entries, the switch that moves them to files, the fake SSH session that forces that,
// or Google's internal API that a token would be used against. The strings are put together here, so this file
// itself does not hold them whole.
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const join2 = (...parts: string[]) => parts.join("");

/** Anywhere in apps/ and packages/. */
const NEVER = [
  join2("oauth", "_creds"), // the Gemini CLI's credential file
  join2("google", "_accounts"), // its account list
  join2("antigravity-", "oauth-token"), // agy's file-stored token (what T3 Code reads)
  join2("gemini-cli-", "oauth"), // the Gemini CLI's keyring service
  join2("FORCE_FILE", "_STORAGE"), // moving agy's sign-in out of the keyring
  join2("cloudcode", "-pa"), // Google's internal endpoint a token would be used against
  join2("v1", "internal:"),
  join2("retrieveUser", "Quota"),
];
/** In the Gemini adapter's own files (apps/host/src/providers/gemini*), besides the above. */
const NEVER_IN_ADAPTER = [
  join2("SSH_", "CONNECTION"), // faking a remote session so agy stores its sign-in in a file
  join2("secret", "-tool"), // reading the Secret Service
  join2("key", "tar"), join2("@napi-rs/", "keyring"), join2("security find-", "generic-password"), // keyring libraries / the macOS keychain
  join2("Credential ", "Manager"),
];

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

it("no source in apps/ or packages/ names agy's credential store or Google's internal API", () => {
  let found = "";
  try {
    found = execFileSync("git", ["grep", "--untracked", "-n", "-I", "-E", NEVER.map(escape).join("|"), "--", "apps", "packages"], { cwd: root, encoding: "utf8" });
  } catch (error) {
    if ((error as { status?: number }).status !== 1) throw error;
  }
  expect(found.split("\n").filter(Boolean).map((line) => line.split(":").slice(0, 2).join(":"))).toEqual([]);
});

it("the Gemini adapter's files touch no keyring and fake no SSH session", () => {
  const dir = join(root, "apps/host/src/providers");
  const files = readdirSync(dir).filter((name) => /^gemini.*\.ts$/.test(name));
  expect(files.length).toBeGreaterThanOrEqual(4);
  const hits = files.flatMap((name) => {
    const text = readFileSync(join(dir, name), "utf8");
    return [...NEVER, ...NEVER_IN_ADAPTER].filter((word) => text.includes(word)).map((word) => `${name}: ${word.slice(0, 4)}…`);
  });
  expect(hits).toEqual([]);
});
