import { existsSync, readFileSync, readdirSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";

// The slides and sheets editing code was written for Electron's main process and runs in the page's worker
// (vite.config.ts, workbenchPlatform). What it takes from `@genoffice/electron-utils` either has a platform stand-in
// or is bundled from the original — and an original may only ask Node for what the platform provides: Vite puts an
// empty module in the place of any other Node module without a word, and whatever the original makes from it as it
// loads stops the whole worker. IeumOffice 0.14 added `proxy-dispatcher`, which makes a node:net BlockList at its
// load; with no stand-in the PowerPoint and Excel editors opened no document at all (found by the first-run check
// before 0.6.4 went out).
const config = readFileSync("apps/office/vite.config.ts", "utf8");
const utils = "vendor/ieumoffice/packages/electron-utils";
const exportsOf = JSON.parse(readFileSync(`${utils}/package.json`, "utf8")).exports as Record<string, string | { default?: string; import?: string }>;
/** Whether workbenchPlatform's BY_NAME answers this module name (keys are written bare or quoted). */
const provided = (name: string) => new RegExp(`(^|\\s)"?${name.replace(/[/.:@-]/g, "\\$&")}"?: (platform|here)\\(`, "m").test(config);
const builtin = (name: string) => name.startsWith("node:") || builtinModules.includes(name);
/** What a module imports at run time (type-only imports are erased), statically or on demand. */
const imports = (code: string) => [...code.matchAll(/(?:^|\n)\s*(?:import|export)\s+(?!type\s)[^'"]*?from\s+['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]/g)].map((match) => (match[1] ?? match[2])!);
/** The main-code modules Workbench replaces (workbenchPlatform's LOCAL and SHEETS_LOCAL): those are not bundled. */
const replaced = (table: string) => {
  const block = new RegExp(`const ${table}: Record<string, string> = \\{([\\s\\S]*?)\\n  \\};`).exec(config)?.[1];
  if (!block) throw new Error(`${table} is not in vite.config.ts as this test reads it`);
  return new Set([...block.matchAll(/"(?:\.\/)?([\w-]+)"/g)].map((match) => match[1]!));
};
const REPLACED = { slides: replaced("LOCAL"), sheets: replaced("SHEETS_LOCAL") };
const mainCode = (app: "slides" | "sheets") => {
  const dir = `vendor/ieumoffice/apps/${app}/src/main`;
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && !REPLACED[app].has(name.replace(/\.tsx?$/, "")))
    .map((name) => `${dir}/${name}`);
};
/** The original file behind `@genoffice/electron-utils/<path>`. */
function original(path: string) {
  const entry = exportsOf[`./${path.split("/").slice(2).join("/")}`];
  const file = typeof entry === "string" ? entry : entry?.default ?? entry?.import;
  if (!file) throw new Error(`${path} is not among the package's exports`);
  return join(utils, file);
}
/** The Node modules an original needs, through the package's own files it imports. */
function nodeNeeds(file: string, seen = new Set<string>()): string[] {
  if (seen.has(file)) return [];
  seen.add(file);
  return imports(readFileSync(file, "utf8")).flatMap((name) => {
    if (builtin(name)) return [name];
    if (!name.startsWith(".")) return [];
    const next = [join(dirname(file), name), join(dirname(file), `${name}.ts`), join(dirname(file), name, "index.ts")].find((path) => existsSync(path) && /\.tsx?$/.test(path));
    return next ? nodeNeeds(next, seen) : [];
  });
}

it("what the slides and sheets main code takes from @genoffice/electron-utils has a stand-in, or its original asks Node only for what the platform provides", () => {
  expect(REPLACED.slides).toContain("pdf-export");
  expect(REPLACED.sheets).toContain("pdf-export");
  const paths = new Set((["slides", "sheets"] as const).flatMap((app) => mainCode(app).flatMap((file) => imports(readFileSync(file, "utf8")))).filter((name) => /^@genoffice\/electron-utils(\/|$)/.test(name)));
  // The check reads real imports: the package itself and the path that was missed in 0.14.
  expect(paths).toContain("@genoffice/electron-utils");
  expect(paths).toContain("@genoffice/electron-utils/proxy-dispatcher");
  const missing = [...paths].filter((path) => !provided(path)).flatMap((path) => nodeNeeds(original(path)).filter((name) => !provided(name)).map((name) => `${path} needs ${name}`));
  expect(missing).toEqual([]);
});

it("the original proxy module is the kind this guards against: it needs node:net, which no page has", () => {
  expect(nodeNeeds(original("@genoffice/electron-utils/proxy-dispatcher"))).toContain("node:net");
  expect(provided("node:net")).toBe(false);
  expect(provided("@genoffice/electron-utils/proxy-dispatcher")).toBe(true);
});

it("the build refuses node:net instead of putting an empty module in its place", () => {
  expect(config).toMatch(/source === "node:net" \|\| source === "net"\) this\.error\(/);
});

it("the proxy stand-in reads no proxy and gives the three names the main code takes", () => {
  const standIn = readFileSync("apps/office/src/platform/electron-utils.ts", "utf8");
  for (const name of ["resolveProxyUrlFromEnv", "redactProxyUrl", "installProxyRoutingDispatcher"]) expect(standIn).toContain(`export const ${name} =`);
  expect(standIn).toContain("export const resolveProxyUrlFromEnv = (): string | null => null;");
});
