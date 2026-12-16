/**
 * doory (0.3+) chooses its interface language from the browser and writes it into <html lang>. Workbench's Korean
 * labels are an overlay on doory's English strings, so the editor stays on English underneath, and the page says it
 * is Korean (screen readers and CJK glyph choice follow it).
 */
export function keepKorean(locale: { getLocale(): string; setLocale(locale: "en"): void }, root: { lang: string }) {
  if (locale.getLocale() !== "en") locale.setLocale("en");
  root.lang = "ko";
}
