// @vitest-environment jsdom
import source from "../html-slide-capture.js?raw";
import { expect, it } from "vitest";

const capture = new Function("window", "document", "MARK", "post", "whenSettled", "VERSION",
  `${source}; return captureSlideDocument;`)(window, document, "data-gx-inspector", () => {}, () => Promise.resolve(), 3) as
  (slides: Element[], current: number) => string | null;

it("keeps the script-drawn slide, its styles and asset base without running the deck again", () => {
  document.head.innerHTML = '<base href="https://example.test/preview/capability/"><style>.active{color:teal}</style>';
  document.body.innerHTML = '<main><section class="slide"><p>Other slide</p></section><section class="slide active"></section></main><script>void 0</script>';
  const slides = [...document.querySelectorAll("section")];
  slides[1]!.innerHTML = '<p>런타임에 그린 장</p><img src="photo.png" onload="void 0">';
  const html = capture(slides, 1)!;
  const snapshot = new DOMParser().parseFromString(html, "text/html");
  expect(snapshot.querySelector("section.active p")?.textContent).toBe("런타임에 그린 장");
  expect(snapshot.body.textContent).not.toContain("Other slide");
  expect(snapshot.querySelector('img')!.getAttribute("src")).toBe("photo.png");
  expect(snapshot.querySelector('base')!.href).toBe(document.baseURI);
  expect(snapshot.querySelector("style")?.textContent).toContain("teal");
  expect(snapshot.querySelector("script, [onload]")).toBeNull();
  expect(slides[0]!.textContent).toBe("Other slide");
});

it("keeps a live sandbox for embedded browsing contexts that a static snapshot cannot reproduce", () => {
  document.body.innerHTML = '<section>A</section><section><iframe title="Live map"></iframe></section>';
  const slides = [...document.querySelectorAll("section")];
  expect(capture(slides, 1)).toBeNull();
});
