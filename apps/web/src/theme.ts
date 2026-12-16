import { useEffect, useState } from "react";
import { ATLAS_SETS, DEFAULT_SET, WORKBENCH_SET } from "./styles/atlas-sets.ts";
import { DEFAULT_HIG, HIG_ROLES, higPalette } from "./styles/hig-palettes.ts";

// Screen theme. The choice lives in the gateway's screen preferences; a local copy of the last
// resolved theme only paints the first frame before the app has loaded them.

export type ThemePref = "system" | "light" | "dark";
export type Theme = "light" | "dark";
/**
 * 색 조합 (설정 › 화면): a person keeps ONE light set and ONE dark set. A set is one of Atlas File Manager's
 * colour sets (styles/atlas-sets.ts; each has a mode) or Workbench (navy rail, teal; both modes).
 */
export type PaletteChoice = { light: string; dark: string };
export type PaletteSet = { id: string; name: string; mode: Theme };
/** The sets of each mode in the order they are offered: the default first, Workbench last. */
export const PALETTE_SETS: Record<Theme, PaletteSet[]> = {
  light: [...ATLAS_SETS.filter((set) => set.mode === "light").map(({ id, name, mode }) => ({ id, name, mode })), { id: WORKBENCH_SET, name: "Workbench", mode: "light" }],
  dark: [...ATLAS_SETS.filter((set) => set.mode === "dark").map(({ id, name, mode }) => ({ id, name, mode })), { id: WORKBENCH_SET, name: "Workbench", mode: "dark" }],
};
const isSetOf = (mode: Theme, value: unknown): value is string => PALETTE_SETS[mode].some((set) => set.id === value);

const FIRST_PAINT_KEY = "workbench.firstPaintTheme";
const FIRST_PAINT_PALETTE_KEY = "workbench.firstPaintPalette";
const FIRST_PAINT_FONT_KEY = "workbench.firstPaintFont";
const FIRST_PAINT_FINISH_KEY = "workbench.firstPaintFinish";
const FIRST_PAINT_HIG_KEY = "workbench.firstPaintHigPalette";
const FIRST_PAINT_DENSITY_KEY = "workbench.firstPaintDensity";
const media = () => window.matchMedia("(prefers-color-scheme: dark)");

export const isThemePref = (value: unknown): value is ThemePref => value === "system" || value === "light" || value === "dark";
/**
 * The stored choice (this PC's screen preferences: `paletteLight`, `paletteDark`). A mode without its field
 * reads the record of before the sets (`palette`): "workbench" was Workbench for both modes; anything else,
 * or nothing, is the default pair (Atlas Light and Graphite), as it always looked.
 */
export function readPalettes(prefs: { palette?: unknown; paletteLight?: unknown; paletteDark?: unknown } | null | undefined): PaletteChoice {
  const old = prefs?.palette === WORKBENCH_SET;
  return {
    light: isSetOf("light", prefs?.paletteLight) ? prefs.paletteLight : old ? WORKBENCH_SET : DEFAULT_SET.light,
    dark: isSetOf("dark", prefs?.paletteDark) ? prefs.paletteDark : old ? WORKBENCH_SET : DEFAULT_SET.dark,
  };
}
/** The first paint's copy: "<light> <dark>"; a copy of before the sets ("atlas" or "workbench") reads as the old record did. */
function readFirstPaintPalette(stored: string | null): PaletteChoice {
  const [light, dark] = (stored ?? "").split(" ");
  return dark === undefined ? readPalettes({ palette: stored }) : readPalettes({ paletteLight: light, paletteDark: dark });
}

/** Old HIG installations use their existing Atlas or Workbench colors until a new palette is picked. */
export function readHigPalettes(prefs: { higPaletteLight?: unknown; higPaletteDark?: unknown }, classic: PaletteChoice): PaletteChoice {
  const read = (mode: Theme, value: unknown) => higPalette(value)?.id ?? (isSetOf(mode, value) ? value : classic[mode]);
  return { light: read("light", prefs.higPaletteLight), dark: read("dark", prefs.higPaletteDark) };
}

export function finishPreference(next: Finish, prefs: Record<string, unknown>) {
  const previous = readFinish(prefs.finish);
  const base = previous === "hig" ? readPalettes(prefs) : DEFAULT_HIG;
  const hig = readHigPalettes(prefs, base);
  return { finish: next, higPaletteLight: hig.light, higPaletteDark: hig.dark };
}

export function resolveTheme(pref: ThemePref, system: Theme): Theme {
  return pref === "system" ? system : pref;
}

/** Before React renders: last theme the window showed, else the system's. */
export function applyFirstPaintTheme() {
  const stored = localStorage.getItem(FIRST_PAINT_KEY);
  const theme: Theme = stored === "light" || stored === "dark" ? stored : media().matches ? "dark" : "light";
  setRootTheme(theme);
  const classic = readFirstPaintPalette(localStorage.getItem(FIRST_PAINT_PALETTE_KEY));
  setRootUiFont(readUiFont(localStorage.getItem(FIRST_PAINT_FONT_KEY)));
  const [finish, glass, paint] = (localStorage.getItem(FIRST_PAINT_FINISH_KEY) ?? "").split(" ");
  const [light, dark] = (localStorage.getItem(FIRST_PAINT_HIG_KEY) ?? "").split(" ");
  setRootPalette(classic, readHigPalettes({ higPaletteLight: light, higPaletteDark: dark }, classic), readFinish(finish));
  setRootFinish(readFinish(finish), glass === "reduce", readFinishPaint(paint));
  setRootDensity(readDensity(localStorage.getItem(FIRST_PAINT_DENSITY_KEY)));
}

export function setRootTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
  localStorage.setItem(FIRST_PAINT_KEY, theme);
}

/**
 * The chosen sets on <html>: `data-palette-light` and `data-palette-dark` (tokens.css's set blocks; each applies
 * in its own mode, also to a pane that keeps the other mode); Workbench sets nothing for its mode.
 */
export function setRootPalette(choice: PaletteChoice, hig: PaletteChoice = choice, finish: Finish = "classic") {
  const root = document.documentElement;
  for (const mode of ["light", "dark"] as const) {
    const palette = finish === "hig" ? higPalette(hig[mode]) : undefined;
    const base = finish === "hig" && !palette ? hig[mode] : choice[mode];
    if (base === WORKBENCH_SET) root.removeAttribute(`data-palette-${mode}`);
    else root.setAttribute(`data-palette-${mode}`, base);
    if (palette) root.setAttribute(`data-hig-${mode}`, palette.family);
    else root.removeAttribute(`data-hig-${mode}`);
    HIG_ROLES.forEach((role, index) => {
      const name = `--hig-${mode}-${role}`;
      if (palette) root.style.setProperty(name, palette[mode][index]!);
      else root.style.removeProperty(name);
    });
  }
  localStorage.setItem(FIRST_PAINT_PALETTE_KEY, `${choice.light} ${choice.dark}`);
  localStorage.setItem(FIRST_PAINT_HIG_KEY, `${hig.light} ${hig.dark}`);
}
/** The set an element is drawn in: the chosen set of its own mode (none for Workbench). The editors' chrome is sent this. */
export function paletteOf(theme: Theme): string | undefined {
  return document.documentElement.dataset[theme === "dark" ? "paletteDark" : "paletteLight"];
}

/** 사용 한도 표시 (설정 › 화면): 목록 칸 아래 (the default; old records), 창 아래 줄, 숨기기. */
export type UsagePlace = "list" | "bottom" | "hidden";
export const readUsagePlace = (value: unknown): UsagePlace => (value === "bottom" || value === "hidden" ? value : "list");
/** 메모리 표시 (설정 › 화면, `memoryShown`): 켜기 (the default; old records), 끄기 only when stored so. */
export const readMemoryShown = (value: unknown): boolean => value !== false;

/** 대화 폭 (설정 › 화면 › 대화 글자, `chatWidth`, 0.5.7): how wide a conversation's reading column and its input are on a
 * wide window. 0.6.4 W3: 화면에 맞춤 (`fit`, the default when nothing was chosen) follows the pane (about 72 % of it, between
 * 720 and 1320 px); 보통 720px, 넓게 880px, 아주 넓게 1040px stay as fixed choices and a stored one is kept. A narrow pane
 * keeps its own width. */
export const CHAT_WIDTHS = [{ id: "fit", label: "화면에 맞춤", px: null }, { id: "normal", label: "보통", px: 720 }, { id: "wide", label: "넓게", px: 880 }, { id: "wider", label: "아주 넓게", px: 1040 }] as const;
export type ChatWidth = (typeof CHAT_WIDTHS)[number]["id"];
export const readChatWidth = (value: unknown): ChatWidth => (value === "normal" || value === "wide" || value === "wider" ? value : "fit");
/** On the document root, read by the conversation's stylesheet (`[data-chat-width] .work-view`; 보통 has no mark). */
export const setRootChatWidth = (width: ChatWidth) => {
  if (typeof document === "undefined") return;
  if (width === "normal") delete document.documentElement.dataset.chatWidth;
  else document.documentElement.dataset.chatWidth = width;
};

/** 화면 밀도 (설정 › 화면, `density`, 0.6.4 W3): 촘촘하게 (the default, for everyone) or 여유 있게 (the 0.6.3 measures). */
export const DENSITIES = [{ id: "compact", label: "촘촘하게" }, { id: "comfortable", label: "여유 있게" }] as const;
export type Density = (typeof DENSITIES)[number]["id"];
export const readDensity = (value: unknown): Density => (value === "comfortable" ? "comfortable" : "compact");
/** On the document root (`:root[data-density]`): tokens.css holds 촘촘하게 on :root and 여유 있게 under the mark. */
export function setRootDensity(density: Density) {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.density = density;
  try { localStorage.setItem(FIRST_PAINT_DENSITY_KEY, density); } catch { /* a window without storage paints compact first */ }
}

/** 글꼴 (설정 › 화면): "pretendard" (the default; old records), "system", or "custom:<family>". */
export type UiFont = string;
export const readUiFont = (value: unknown): UiFont =>
  value === "system" || (typeof value === "string" && /^custom:.+/.test(value.trim())) ? (value as string).trim() : "pretendard";
/** The stack the choice puts on <html> (none for Pretendard); a named face falls back to Pretendard. */
export function uiFontStack(font: UiFont): string | null {
  if (font === "system") return "var(--font-system)";
  if (font.startsWith("custom:")) return `"${font.slice(7).replace(/["\\]/g, "")}", var(--font-pretendard)`;
  return null;
}
export function setRootUiFont(font: UiFont) {
  const stack = uiFontStack(font);
  if (stack) document.documentElement.style.setProperty("--font-choice", stack);
  else document.documentElement.style.removeProperty("--font-choice");
  localStorage.setItem(FIRST_PAINT_FONT_KEY, font);
}

export function useSystemTheme(): Theme {
  const [theme, setTheme] = useState<Theme>(() => (media().matches ? "dark" : "light"));
  useEffect(() => {
    const query = media();
    const onChange = () => setTheme(query.matches ? "dark" : "light");
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  return theme;
}

/**
 * 마감 (설정 › 화면, unit G — the owner's decision 2026-12-03): 클래식 (today's look; the default, and every record of
 * before) or HIG (<html data-finish="hig">: the luminous frame, glass navigation, Rune icons). 투명 효과 줄이기 puts
 * <html data-finish-glass="off"> (HIG's glass opaque, its backdrop flat). The first paint's copy: "<finish> <reduce|on>".
 */
export type Finish = "classic" | "hig";
export const readFinish = (value: unknown): Finish => (value === "hig" ? "hig" : "classic");
/** 그리기 (under HIG): 자동, 전체 효과, 가볍게. */
export type FinishPaint = "auto" | "full" | "light";
export const readFinishPaint = (value: unknown): FinishPaint => (value === "full" || value === "light" ? value : "auto");
export function setRootFinish(finish: Finish, reduceTransparency: boolean, paint: FinishPaint = "auto") {
  const root = document.documentElement;
  if (finish === "hig") root.dataset.finishPaint = paint; else delete root.dataset.finishPaint;
  if (finish === "hig" && root.dataset.finish !== "hig") root.dataset.finish = "hig";
  if (finish === "classic") delete root.dataset.finish;
  if (finish === "hig" && reduceTransparency) root.dataset.finishGlass = "off"; else delete root.dataset.finishGlass;
  localStorage.setItem(FIRST_PAINT_FINISH_KEY, `${finish} ${reduceTransparency ? "reduce" : "on"} ${paint}`);
}
