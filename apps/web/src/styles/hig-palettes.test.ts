import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { HIG_PALETTES, HIG_ROLES, type HigColors } from "./hig-palettes.ts";

// 0.6.4 round 2: the HIG finish paints the whole screen from a palette's six full-chroma roles, through the
// mixes written in hig-palettes.css. Words no longer stand bare on the vivid backdrop: the top bar's title and
// the bottom usage line now sit on frosted capsules (--hig-capsule / --fin-capsule), so this test verifies both
// solid surfaces and translucent overlays (--fin-rail-tint, --fin-glass-tint, --fin-capsule) composited over
// every full-chroma backdrop stop, plus all four derived hues (--hig-hue-1..4), all four washes (--hig-wash-1..4),
// and both ends of every gradient pill, row, tab, rail tile and primary key.

// Vitest runs from the repository root (as the other style tests read their sheets).
const SHEET = readFileSync(resolve("apps/web/src/styles/hig-palettes.css"), "utf8");

type Rgb = readonly [number, number, number];
const fromHex = (value: string): Rgb => {
  const m = /^#([0-9a-f]{6})$/i.exec(value.trim());
  if (!m) throw new Error(`not a six-digit colour: ${value}`);
  const n = Number.parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const srgbToLinear = (c: number) => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
const linearToSrgb = (c: number) => { const clamped = Math.min(1, Math.max(0, c)); return (clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * clamped ** (1 / 2.4) - 0.055) * 255; };
const luminance = ([r, g, b]: Rgb) => 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
const contrast = (a: Rgb, b: Rgb) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]; return (hi + 0.05) / (lo + 0.05); };

const toOklab = ([r, g, b]: Rgb): readonly [number, number, number] => {
  const lr = srgbToLinear(r), lg = srgbToLinear(g), lb = srgbToLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
  ];
};
const fromOklabRaw = ([L, A, B]: readonly [number, number, number]): readonly [number, number, number] => {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.2914855480 * B) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  ];
};
const fromOklab = (lab: readonly [number, number, number]): Rgb => fromOklabRaw(lab).map(linearToSrgb) as unknown as Rgb;
const composite = (fg: Rgb, alpha: number, bg: Rgb): Rgb => [0, 1, 2].map((i) => fg[i]! * alpha + bg[i]! * (1 - alpha)) as unknown as Rgb;

/** The declarations of the rule that follows a comment starting with these words. */
function blockAfter(comment: string) {
  const at = SHEET.indexOf(`/* ${comment}`);
  if (at < 0) throw new Error(`hig-palettes.css no longer has the rule under "${comment}"`);
  const open = SHEET.indexOf("{", at), close = SHEET.indexOf("}", open);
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

/** Evaluate `oklch(from <base> <L> min(calc(c * <scale>), <max>) h)` with sRGB gamut mapping or clipping. */
function relativeOklch(text: string, names: Map<string, string>, depth: number, gamutMap: boolean): Rgb {
  const m = /^oklch\(\s*from\s+(var\(--[\w-]+\)|#[0-9a-f]{6})\s+([\d.]+)\s+min\(calc\(c\s*\*\s*([\d.]+)\)\s*,\s*([\d.]+)\)\s+h\s*\)$/i.exec(text);
  if (!m) throw new Error(`an oklch() expression this test cannot read: ${text}`);
  const base = colour(m[1]!, names, depth + 1, gamutMap);
  const L = Number(m[2]), scale = Number(m[3]), maxC = Number(m[4]);
  const [, a0, b0] = toOklab(base);
  const h = Math.atan2(b0, a0);
  const targetC = Math.min(Math.hypot(a0, b0) * scale, maxC);
  if (!gamutMap) return fromOklab([L, targetC * Math.cos(h), targetC * Math.sin(h)]);
  const inGamut = (c: number) => fromOklabRaw([L, c * Math.cos(h), c * Math.sin(h)]).every((v) => v >= -1e-4 && v <= 1 + 1e-4);
  if (inGamut(targetC)) return fromOklab([L, targetC * Math.cos(h), targetC * Math.sin(h)]);
  let lo = 0, hi = targetC;
  for (let i = 0; i < 20; i++) { const mid = (lo + hi) / 2; if (inGamut(mid)) lo = mid; else hi = mid; }
  return fromOklab([L, lo * Math.cos(h), lo * Math.sin(h)]);
}

/** A colour as the browser would work it out: a role, another surface, `color-mix(in srgb|oklab, …)`, or `oklch(from …)`. */
function colour(expression: string, names: Map<string, string>, depth = 0, gamutMap = false): Rgb {
  const text = expression.trim();
  if (depth > 14) throw new Error(`a surface refers to itself: ${text}`);
  if (text.startsWith("#")) return fromHex(text);
  const named = /^var\((--[\w-]+)\)$/.exec(text);
  if (named) {
    const value = names.get(named[1]!);
    if (value === undefined) throw new Error(`${named[1]} is not defined where the palette's surfaces are`);
    return colour(value, names, depth + 1, gamutMap);
  }
  if (text.startsWith("oklch(") && text.endsWith(")")) return relativeOklch(text, names, depth, gamutMap);
  if (text.startsWith("color-mix(") && text.endsWith(")")) {
    const [space, first, second] = parts(text.slice("color-mix(".length, -1));
    if ((space !== "in srgb" && space !== "in oklab") || !first || !second) throw new Error(`a mix this test cannot read: ${text}`);
    const share = (part: string) => { const m = /\s+([\d.]+)%$/.exec(part); return m ? { colour: part.slice(0, m.index), share: Number(m[1]) } : { colour: part, share: null }; };
    const a = share(first), b = share(second);
    const p = a.share ?? (b.share === null ? 50 : 100 - b.share), q = b.share ?? 100 - p;
    const one = colour(a.colour, names, depth + 1, gamutMap), two = colour(b.colour, names, depth + 1, gamutMap);
    if (space === "in oklab") {
      const oa = toOklab(one), ob = toOklab(two);
      return fromOklab([0, 1, 2].map((i) => (oa[i]! * p + ob[i]! * q) / (p + q)) as unknown as [number, number, number]);
    }
    return [0, 1, 2].map((i) => (one[i]! * p + two[i]! * q) / (p + q)) as unknown as Rgb;
  }
  throw new Error(`a colour this test cannot read: ${text}`);
}

/** Resolve a translucent glass token (`color-mix(in srgb, var(--hig-...), N%, transparent)`) over a backdrop colour. */
function overlay(name: string, names: Map<string, string>, backdrop: Rgb, gamutMap = false): Rgb {
  const expr = names.get(name);
  if (!expr) throw new Error(`${name} is not defined in the ladder`);
  const m = /^color-mix\(in srgb,\s*(var\(--[\w-]+\))\s+([\d.]+)%,\s*transparent\)$/.exec(expr.trim());
  if (!m) throw new Error(`expected translucent overlay for ${name}: ${expr}`);
  return composite(colour(m[1]!, names, 0, gamutMap), Number(m[2]) / 100, backdrop);
}

const MODES = [
  { mode: "light", ladder: "Light material ladder", perceptual: "Light perceptual hues" },
  { mode: "dark", ladder: "Dark material ladder", perceptual: "Dark perceptual hues" },
] as const;

/** Build the resolved token map for a palette, either fallback (`oklab` mixes) or perceptual (`oklch(from ...)`). */
function makeEnv(roles: HigColors, ladderComment: string, perceptualComment?: string) {
  const names = blockAfter(ladderComment);
  if (perceptualComment) for (const [k, v] of blockAfter(perceptualComment)) names.set(k, v);
  HIG_ROLES.forEach((role, index) => names.set(`--hig-${role}`, roles[index]!));
  // The sheet's one outside colour: the lit white of the finish (tokens.css `--fin-lit-1: oklch(100% 0 0)`).
  names.set("--fin-lit-1", "#ffffff");
  return names;
}

// Solid surfaces where words stand: panels, fields, code well, topbar/usage capsule, current row & tab gradient ends,
// pinned request header, empty state, and all four chip washes.
const INK_GROUNDS = [
  "--hig-body", "--hig-glass", "--hig-rail", "--hig-field", "--hig-well", "--hig-capsule",
  "--hig-current", "--hig-row-a", "--hig-row-b", "--hig-tab-a", "--hig-tab-b",
  "--hig-strip-a", "--hig-strip-b", "--hig-strip-c",
  "--hig-pin-bg", "--hig-empty-bg",
  "--hig-user-bg", "--hig-log-bg",
  "--hig-wash-1", "--hig-wash-2", "--hig-wash-3", "--hig-wash-4",
];
const QUIET_GROUNDS = [
  "--hig-body", "--hig-glass", "--hig-rail", "--hig-field", "--hig-capsule",
  "--hig-strip-a", "--hig-strip-b", "--hig-strip-c", "--hig-empty-bg",
  "--hig-user-bg", "--hig-log-bg",
];
const ACCENT_WORD_GROUNDS = [
  "--hig-body", "--hig-glass", "--hig-rail", "--hig-field", "--hig-capsule",
  "--hig-current", "--hig-row-a", "--hig-row-b", "--hig-tab-a", "--hig-tab-b", "--hig-user-bg", "--hig-wash-4",
];
const BACKDROP_STOPS = ["--hig-wall-base", "--hig-wall-glow", "--hig-wall-tint", "--hig-wall-edge"];
const GLASS_OVERLAYS = ["--fin-rail-tint", "--fin-glass-tint", "--fin-capsule"];
const HUE_TOKENS = ["--hig-hue-1", "--hig-hue-2", "--hig-hue-3", "--hig-hue-4"] as const;
const WASH_TOKENS = ["--hig-wash-1", "--hig-wash-2", "--hig-wash-3", "--hig-wash-4"] as const;

describe("HIG palettes: every palette can be read, in light and in dark", () => {
  it("has the 21 palettes, each with six colours a mode", () => {
    expect(HIG_PALETTES).toHaveLength(21);
    for (const palette of HIG_PALETTES) for (const { mode } of MODES) {
      expect(palette[mode], `${palette.id} ${mode}`).toHaveLength(6);
      for (const value of palette[mode]) expect(value, `${palette.id} ${mode}`).toMatch(/^#[0-9A-F]{6}$/);
    }
  });

  it("words hold 4.5 : 1 and marks 3 : 1 across all panels, capsules, gradient ends, washes, hues and composited glass", () => {
    const short: string[] = [];
    const need = (label: string, least: number, text: Rgb, ground: Rgb) => {
      const got = contrast(text, ground);
      if (got < least) short.push(`${label}: ${got.toFixed(2)} < ${least}`);
    };
    for (const palette of HIG_PALETTES) for (const { mode, ladder, perceptual } of MODES) {
      for (const variant of [
        { tag: "oklch-clip", names: makeEnv(palette[mode], ladder, perceptual), gamutMap: false },
        { tag: "oklch-map", names: makeEnv(palette[mode], ladder, perceptual), gamutMap: true },
        { tag: "fallback", names: makeEnv(palette[mode], ladder), gamutMap: false },
      ]) {
        const of = (name: string) => colour(`var(${name})`, variant.names, 0, variant.gamutMap);
        const where = `${palette.id} ${mode} [${variant.tag}]`;
        const ink = of("--hig-ink"), quiet = of("--hig-quiet"), accent = of("--hig-accent");

        // Primary & quiet words on every solid surface, gradient end, wash and capsule.
        for (const ground of INK_GROUNDS) need(`${where} ink on ${ground}`, 4.5, ink, of(ground));
        for (const ground of QUIET_GROUNDS) need(`${where} quiet on ${ground}`, 4.5, quiet, of(ground));

        // Translucent rail, list and topbar/usage capsules composited over every full-chroma backdrop stop.
        for (const glass of GLASS_OVERLAYS) {
          for (const stop of BACKDROP_STOPS) {
            const comp = overlay(glass, variant.names, of(stop), variant.gamutMap);
            need(`${where} ink on ${glass}/${stop}`, 4.5, ink, comp);
            need(`${where} quiet on ${glass}/${stop}`, 4.5, quiet, comp);
            need(`${where} accent on ${glass}/${stop}`, 4.5, accent, comp);
          }
        }

        // Accent as words on panels, current row, tab pills and accent wash.
        for (const ground of ACCENT_WORD_GROUNDS) need(`${where} accent on ${ground}`, 4.5, accent, of(ground));

        // All four derived hue tokens (--hig-hue-1..4) as words on body, list, rail, capsule and their own washes.
        for (let i = 0; i < 4; i++) {
          const hue = of(HUE_TOKENS[i]!);
          for (const ground of ["--hig-body", "--hig-glass", "--hig-rail", "--hig-capsule"]) {
            need(`${where} ${HUE_TOKENS[i]} on ${ground}`, 4.5, hue, of(ground));
          }
          need(`${where} ${HUE_TOKENS[i]} on ${WASH_TOKENS[i]}`, 4.5, hue, of(WASH_TOKENS[i]!));
        }

        // Primary filled key words on both gradient ends, hover and press.
        const onKey = of("--hig-on-key");
        for (const key of ["--hig-key-a", "--hig-key-b", "--hig-key-hover", "--hig-key-press"]) {
          need(`${where} key words on ${key}`, 4.5, onKey, of(key));
        }

        // 0.6.4 high-contrast selected row, active tab and active rail tile surfaces.
        const onSel = of("--hig-sel-on");
        for (const sel of [
          "--hig-sel-row-a", "--hig-sel-row-b", "--hig-sel-row-hover", "--hig-sel-row-press",
          "--hig-sel-tab-a", "--hig-sel-tab-b", "--hig-sel-tab-press",
          "--hig-sel-rail-a", "--hig-sel-rail-b",
        ]) {
          need(`${where} selection words on ${sel}`, 4.5, onSel, of(sel));
        }

        // Marks (>= 3 : 1): active rail tile icon on both ends, input resting border on body & field.
        for (const tile of ["--hig-rail-tile-a", "--hig-rail-tile-b"]) need(`${where} accent mark on ${tile}`, 3, accent, of(tile));
        for (const ground of ["--hig-body", "--hig-field"]) need(`${where} edge line on ${ground}`, 3, of("--hig-edge-line"), of(ground));
      }
    }
    expect(short).toEqual([]);
  });

  it("the panels step one way: backdrop, rail, list, body (lighter in light, lifted in dark)", () => {
    const wrong: string[] = [];
    for (const palette of HIG_PALETTES) for (const { mode, ladder } of MODES) {
      const names = makeEnv(palette[mode], ladder);
      const steps = ["--hig-rail", "--hig-glass", "--hig-body"].map((name) => luminance(colour(`var(${name})`, names)));
      if (!(steps[0]! < steps[1]! && steps[1]! < steps[2]!)) wrong.push(`${palette.id} ${mode}: ${steps.map((step) => step.toFixed(4)).join(" → ")}`);
    }
    expect(wrong).toEqual([]);
  });
});
