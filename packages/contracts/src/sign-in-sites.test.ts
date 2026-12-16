import { describe, expect, it } from "vitest";
import { SIGN_IN_SITES, signedIn, signedInSites } from "./sign-in-sites.ts";

const site = (id: string) => SIGN_IN_SITES.find((entry) => entry.id === id)!;

describe("sign-in sites (names and domains only)", () => {
  it("knows the seven sites, each with an https sign-in page", () => {
    expect(SIGN_IN_SITES.map((entry) => entry.label)).toEqual(["Google", "네이버", "GitHub", "Dropbox", "Notion", "Slack", "Microsoft"]);
    for (const entry of SIGN_IN_SITES) expect(new URL(entry.signInUrl).protocol).toBe("https:");
  });

  it("is signed in by the site's cookie name on its domain or below it, with or without a leading dot", () => {
    expect(signedIn(site("google"), [{ domain: ".google.com", name: "SID" }])).toBe(true);
    expect(signedIn(site("google"), [{ domain: "accounts.google.com", name: "__Secure-1PSID" }])).toBe(true);
    expect(signedIn(site("github"), [{ domain: "github.com", name: "user_session" }])).toBe(true);
    expect(signedIn(site("notion"), [{ domain: ".www.notion.so", name: "token_v2" }])).toBe(true);
    expect(signedIn(site("slack"), [{ domain: ".slack.com", name: "d" }])).toBe(true);
    expect(signedIn(site("microsoft"), [{ domain: "login.microsoftonline.com", name: "ESTSAUTHPERSISTENT" }])).toBe(true);
  });

  it("is not signed in by a look-alike domain, another site's cookie or a cookie that is set signed out", () => {
    expect(signedIn(site("google"), [{ domain: "evilgoogle.com", name: "SID" }])).toBe(false);
    expect(signedIn(site("google"), [{ domain: "google.com.evil.example", name: "SID" }])).toBe(false);
    expect(signedIn(site("github"), [{ domain: ".github.com", name: "_gh_sess" }, { domain: ".github.com", name: "logged_in" }])).toBe(false);
    expect(signedIn(site("naver"), [{ domain: ".naver.com", name: "NNB" }])).toBe(false);
    expect(signedIn(site("slack"), [{ domain: ".example.com", name: "d" }])).toBe(false);
    expect(signedIn(site("microsoft"), [{ domain: ".microsoft.com", name: "MSPAuth" }])).toBe(false);
  });

  it("lists the signed-in sites in the table's order", () => {
    expect(signedInSites([{ domain: "github.com", name: "user_session" }, { domain: ".google.com", name: "SID" }, { domain: ".dropbox.com", name: "jar" }]).map((entry) => entry.label)).toEqual(["Google", "GitHub", "Dropbox"]);
    expect(signedInSites([])).toEqual([]);
  });
});
