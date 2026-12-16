/**
 * Which sites a browser profile is signed in to, from the NAME and DOMAIN of each site's sign-in cookie — a cookie's
 * value is never read or passed on. One table for both browsers: the web tabs (설정 › 연결 › 웹 탭 로그인, read by the
 * desktop shell for exactly the domains below) and the AI's own Chromium (`apps/host/src/browse.ts`).
 */
export type SignInSite = {
  id: "google" | "naver" | "github" | "dropbox" | "notion" | "slack" | "microsoft";
  label: string;
  /** The cookie's domain, without a leading dot, is one of these or below one of them. */
  domains: string[];
  /** Any one of these cookie names on one of those domains means signed in. */
  names: string[];
  /** Where 「로그인」 opens. */
  signInUrl: string;
};

export const SIGN_IN_SITES: readonly SignInSite[] = [
  { id: "google", label: "Google", domains: ["google.com"], names: ["SID", "__Secure-1PSID", "__Secure-3PSID"], signInUrl: "https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fmail.google.com%2Fmail%2F" },
  { id: "naver", label: "네이버", domains: ["naver.com"], names: ["NID_AUT"], signInUrl: "https://nid.naver.com/nidlogin.login" },
  { id: "github", label: "GitHub", domains: ["github.com"], names: ["user_session"], signInUrl: "https://github.com/login" },
  { id: "dropbox", label: "Dropbox", domains: ["dropbox.com"], names: ["jar"], signInUrl: "https://www.dropbox.com/login" },
  { id: "notion", label: "Notion", domains: ["notion.so", "notion.com"], names: ["token_v2"], signInUrl: "https://www.notion.so/login" },
  { id: "slack", label: "Slack", domains: ["slack.com"], names: ["d"], signInUrl: "https://slack.com/signin" },
  { id: "microsoft", label: "Microsoft", domains: ["microsoftonline.com", "live.com"], names: ["ESTSAUTHPERSISTENT", "ESTSAUTH", "__Host-MSAAUTH", "MSPAuth"], signInUrl: "https://login.microsoftonline.com/" },
];

/** A cookie as the shells report it: its domain and name, nothing else. */
export type CookieMark = { domain: string; name: string };

const onDomain = (cookieDomain: string, domain: string) => {
  const host = cookieDomain.trim().toLowerCase().replace(/^\./, "");
  return host === domain || host.endsWith(`.${domain}`);
};

/** Whether `site`'s sign-in cookie is among `cookies`. */
export function signedIn(site: SignInSite, cookies: readonly CookieMark[]): boolean {
  return cookies.some((cookie) => site.names.includes(cookie.name) && site.domains.some((domain) => onDomain(cookie.domain, domain)));
}

/** The sites `cookies` show signed in, in the table's order. */
export function signedInSites(cookies: readonly CookieMark[]): SignInSite[] {
  return SIGN_IN_SITES.filter((site) => signedIn(site, cookies));
}
