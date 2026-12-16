import { expect, it, vi } from "vitest";
import { keepKorean } from "./language";

// doory 0.3.1 picks its interface language from the browser (English, or Chinese when the browser asks for it) and
// writes it into <html lang> as its modules load. Workbench's design page is Korean: the Korean overlay sits on the
// English strings, so the editor must stay on English underneath and the page must say it is Korean.

it("keeps the editor on its English strings (where the Korean overlay lives) and the page marked Korean", () => {
  const root = { lang: "en" };
  const locale = { getLocale: () => "zh-CN", setLocale: vi.fn() };
  keepKorean(locale, root);
  expect(locale.setLocale).toHaveBeenCalledWith("en");
  expect(root.lang).toBe("ko");
});

it("leaves an English editor alone and still marks the page Korean", () => {
  const root = { lang: "en" };
  const locale = { getLocale: () => "en", setLocale: vi.fn() };
  keepKorean(locale, root);
  expect(locale.setLocale).not.toHaveBeenCalled();
  expect(root.lang).toBe("ko");
});
