import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { HIG_PALETTES, HIG_ROLES, type HigColors } from "./hig-palettes.ts";

// 0.6.4 S2: the HIG finish paints the whole screen from a palette's six roles, through the mixes written in
// hig-palettes.css. This test reads those mixes from the sheet itself and works out, for every palette in light and
// in dark, what the words and marks stand on — so a palette or a mix changed later cannot quietly become hard to read.

// Vitest runs from the repository root (as the other style tests read their sheets).
const SHEET = readFileSync(resolve("apps/web/src/styles/hig-palettes.css"), "utf8");

type Rgb = readonly [number, number, number];
const fromHex = (value: string): Rgb => {
  const m = /^#([0-9a-f]{6})$/i.exec(value.trim());
  if (!m) throw new Error(`not a six-digit colour: ${value}`);
  const n = Number.parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const luminance = ([r, g, b]: Rgb) => {
  const linear = (c: number) => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
};
const contrast = (a: Rgb, b: Rgb) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]; return (hi + 0.05) / (lo + 0.05); };

/** The declarations of the rule that follows a comment starting with these words. */
function ladder(comment: string) {
  const at = SHEET.indexOf(`/* ${comment}`);
  if (at < 0) throw new Error(`hig-palettes.css no longer has the rule under "${comment}"`);
  const open = SHEET.indexOf("{", at), close = SHEET.indexOf("\n}", open);
  const found = new Map<string, string>();
  for (const m of SHEET.slice(open + 1, close).matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) found.set(m[1]!, m[2]!.trim());
  return found;
}

/** The parts of a function's arguments, cut at the commas that are not inside another function. */
function parts(inside: string) {
  const out: string[] = [];
  let depth = 0, from = 0;
  for (let i = 0; i < inside.length; i++) {
    const c = inside[i];
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === "," && depth === 0) { out.push(inside.slice(from, i).trim()); from = i + 1; }
  }
  out.push(inside.slice(from).trim());
  return out;
}

/** A colour as the browser would work it out: a role, another surface, or `color-mix(in srgb, …)` of two. */
function colour(expression: string, names: Map<string, string>, depth = 0): Rgb {
  const text = expression.trim();
  if (depth > 12) throw new Error(`a surface refers to itself: ${text}`);
  if (text.startsWith("#")) return fromHex(text);
  const named = /^var\((--[\w-]+)\)$/.exec(text);
  if (named) {
    const value = names.get(named[1]!);
    if (value === undefined) throw new Error(`${named[1]} is not defined where the palette's surfaces are`);
    return colour(value, names, depth + 1);
  }
  if (text.startsWith("color-mix(") && text.endsWith(")")) {
    const [space, first, second] = parts(text.slice("color-mix(".length, -1));
    if (space !== "in srgb" || !first || !second) throw new Error(`a mix this test cannot read: ${text}`);
    const share = (part: string) => { const m = /\s+([\d.]+)%$/.exec(part); return m ? { colour: part.slice(0, m.index), share: Number(m[1]) } : { colour: part, share: null }; };
    const a = share(first), b = share(second);
    const p = a.share ?? (b.share === null ? 50 : 100 - b.share), q = b.share ?? 100 - p;
    const one = colour(a.colour, names, depth + 1), two = colour(b.colour, names, depth + 1);
    return [0, 1, 2].map((i) => (one[i]! * p + two[i]! * q) / (p + q)) as unknown as Rgb;
  }
  throw new Error(`a colour this test cannot read: ${text}`);
}

const MODES = [
  { mode: "light", comment: "Light material ladder" },
  { mode: "dark", comment: "Dark material ladder" },
] as const;

/** What a palette's surfaces come to, by name (`--hig-body`, `--hig-rail` …). */
function surfaces(roles: HigColors, comment: string) {
  const names = ladder(comment);
  HIG_ROLES.forEach((role, index) => names.set(`--hig-${role}`, roles[index]!));
  // The sheet's one outside colour: the lit white of the finish (tokens.css `--fin-lit-1: oklch(100% 0 0)`).
  names.set("--fin-lit-1", "#ffffff");
  return (name: string) => colour(`var(${name})`, names);
}

// Where words stand: the three panels, the input, the code well, the current row, and the bare backdrop.
const GROUNDS = ["--hig-body", "--hig-glass", "--hig-rail", "--hig-field", "--hig-well", "--hig-current"];
const BACKDROP = ["--hig-wall-ground", "--hig-wall-base", "--hig-wall-glow", "--hig-wall-tint", "--hig-wall-edge"];

describe("HIG palettes: every palette can be read, in light and in dark", () => {
  it("has the 21 palettes, each with six colours a mode", () => {
    expect(HIG_PALETTES).toHaveLength(21);
    for (const palette of HIG_PALETTES) for (const { mode } of MODES) {
      expect(palette[mode], `${palette.id} ${mode}`).toHaveLength(6);
      for (const value of palette[mode]) expect(value, `${palette.id} ${mode}`).toMatch(/^#[0-9A-F]{6}$/);
    }
  });

  it("words hold 4.5 : 1 and marks 3 : 1 on every surface a palette paints, the bare backdrop included", () => {
    const short: string[] = [];
    const need = (label: string, least: number, text: Rgb, ground: Rgb) => { const got = contrast(text, ground); if (got < least) short.push(`${label}: ${got.toFixed(2)} < ${least}`); };
    for (const palette of HIG_PALETTES) for (const { mode, comment } of MODES) {
      const of = surfaces(palette[mode], comment), where = `${palette.id} ${mode}`;
      const ink = of("--hig-ink"), quiet = of("--hig-quiet"), accent = of("--hig-accent");
      for (const ground of [...GROUNDS, ...BACKDROP]) need(`${where} ink on ${ground}`, 4.5, ink, of(ground));
      // Quiet words (times, hints, the usage line) are not drawn on the current row or in the code well.
      for (const ground of ["--hig-body", "--hig-glass", "--hig-rail", "--hig-field", ...BACKDROP]) need(`${where} quiet on ${ground}`, 4.5, quiet, of(ground));
      // The accent as words: links and the current tab's label on the sheet, the current row's label.
      for (const ground of ["--hig-body", "--hig-glass", "--hig-field", "--hig-current"]) need(`${where} accent on ${ground}`, 4.5, accent, of(ground));
      // The key button's own words, resting, under the pointer and pressed.
      for (const key of ["--hig-accent", "--hig-key-hover", "--hig-key-press"]) need(`${where} key words on ${key}`, 4.5, of("--hig-on-key"), of(key));
      // Marks: the accent as an icon or a marker on the rail and the backdrop; the line around an input.
      for (const ground of ["--hig-rail", ...BACKDROP]) need(`${where} accent mark on ${ground}`, 3, accent, of(ground));
      for (const ground of ["--hig-body", "--hig-field"]) need(`${where} edge line on ${ground}`, 3, of("--hig-edge-line"), of(ground));
    }
    expect(short).toEqual([]);
  });

  it("the panels step one way: backdrop, rail, list, body (lighter in light, lifted in dark)", () => {
    const wrong: string[] = [];
    for (const palette of HIG_PALETTES) for (const { mode, comment } of MODES) {
      const of = surfaces(palette[mode], comment);
      const steps = ["--hig-rail", "--hig-glass", "--hig-body"].map((name) => luminance(of(name)));
      if (!(steps[0]! < steps[1]! && steps[1]! < steps[2]!)) wrong.push(`${palette.id} ${mode}: ${steps.map((step) => step.toFixed(4)).join(" → ")}`);
    }
    expect(wrong).toEqual([]);
  });
});
