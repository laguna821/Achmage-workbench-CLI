// @vitest-environment jsdom
// 0.6.4 W5: pictures that come one after another are one strip of thumbnails of one height; a click opens the viewer
// at that picture, ← / → page (stopping at the ends), a counter says 2 / 3, Esc closes and focus returns.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Attachment } from "@workbench/contracts";

vi.mock("../api.ts", () => ({
  attachmentHostId: () => "host",
  retainAttachmentUrl: (id: string) => ({ promise: Promise.resolve(`blob:${id}`), release: vi.fn() }),
}));
vi.mock("../../../../vendor/paseo/image-decoding/image-decoding.ts", () => ({ decodeMarkdownImage: async () => undefined }));
vi.mock("../mobile-platform.ts", () => ({ canShareFile: () => false, downloadAttachment: vi.fn(), pickedFiles: vi.fn(), shareableFile: async (url: string, name: string) => new File([url], name), shareFile: vi.fn() }));

import { AttachmentStrip } from "./Attachments.tsx";
import { PictureStrip } from "./PictureStrip.tsx";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const picture = (id: string) => ({ id, name: `${id}.png`, mime: "image/png", size: 10 }) as Attachment;
const file = { id: "doc", name: "회의록.pdf", mime: "application/pdf", size: 1 } as Attachment;

it("three pictures in a row are one strip of three; a file sent with them stays a chip beside the strip", () => {
  const { container } = render(<AttachmentStrip attachments={[picture("화면1"), picture("화면2"), file, picture("화면3")]} />);
  const strips = container.querySelectorAll(".picture-strip");
  expect(strips).toHaveLength(1);
  expect(strips[0]!.querySelectorAll(".attach-thumb")).toHaveLength(3);
  expect((strips[0] as HTMLElement).dataset.count).toBe("3");
  expect(container.querySelector(".attach-file")?.textContent).toContain("회의록.pdf");
});

it("a click opens the viewer at that picture; → goes on and stops at the last, ← stops at the first; Esc closes and focus returns", async () => {
  render(<PictureStrip attachments={[picture("화면1"), picture("화면2"), picture("화면3")]} />);
  const second = screen.getByRole("button", { name: "화면2.png 크게 보기" });
  await waitFor(() => expect(second.hasAttribute("disabled")).toBe(false));
  second.focus();
  fireEvent.click(second);
  const counter = () => document.querySelector(".attach-count")?.textContent;
  expect(screen.getByRole("dialog", { name: "화면2.png" })).toBeTruthy();
  expect(counter()).toBe("2 / 3");
  fireEvent.keyDown(window, { key: "ArrowRight" });
  expect(counter()).toBe("3 / 3");
  expect(screen.getByRole("button", { name: "다음 그림" }).hasAttribute("disabled")).toBe(true);
  fireEvent.keyDown(window, { key: "ArrowRight" });
  expect(counter()).toBe("3 / 3");
  fireEvent.click(screen.getByRole("button", { name: "이전 그림" }));
  fireEvent.keyDown(window, { key: "ArrowLeft" });
  fireEvent.keyDown(window, { key: "ArrowLeft" });
  expect(counter()).toBe("1 / 3");
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(second);
});

it("pictures one after another in an answer (markdown images) are one strip; a picture inside a sentence is not", async () => {
  const { Transcript } = await import("./Transcript.tsx");
  const { DocContext } = await import("./DocCards.tsx");
  const { initialState } = await import("../state.ts");
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  Element.prototype.scrollIntoView = vi.fn();
  const media = ["a", "b", "c"].map((id) => ({ source: `${id}.png`, attachment: picture(id) }));
  const { container } = render(
    <DocContext.Provider value={{ state: { ...initialState }, actions: {} } as never}>
      <Transcript sessionId="s1" provider="codex" running={false} loading={false} onAnswer={() => {}} items={[
        { kind: "user", id: "u", text: "화면을 보여 줘", at: 0 },
        { kind: "assistant", id: "a", text: "세 화면입니다.\n\n![](a.png)\n![](b.png)\n![](c.png)\n\n문장 속 ![](a.png) 그림.", streaming: false, at: 1, media },
      ] as never} />
    </DocContext.Provider>,
  );
  const strips = container.querySelectorAll(".turn-answer .picture-strip");
  expect(strips).toHaveLength(1);
  expect(strips[0]!.querySelectorAll(".message-image")).toHaveLength(3);
  vi.unstubAllGlobals();
});
