// @vitest-environment jsdom
import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { configurePdfLoader, PdfLoaderButton } from "./pdf-loader.tsx";
import type { Gateway, Init } from "./bridge.ts";

it("runs recognition for the current PDF when its local engine becomes ready in the open dialog", async () => {
  const status = { coreReady: true, ocrReady: true, state: "idle" };
  const gateway = { pdf: async () => status } as unknown as Gateway;
  configurePdfLoader({ artifact: { id: "scan" } } as Init, gateway, () => 1, async () => true);
  const previous = vi.fn(), current = vi.fn();
  const view = render(createElement(PdfLoaderButton, { onRecognize: previous }));
  fireEvent.click(screen.getByRole("button", { name: "글자 추출" }));
  await screen.findByRole("button", { name: "스캔 페이지 글자 읽기" });
  view.rerender(createElement(PdfLoaderButton, { onRecognize: current }));
  fireEvent.click(screen.getByRole("button", { name: "스캔 페이지 글자 읽기" }));
  expect(current).toHaveBeenCalledOnce();
  expect(previous).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
  view.unmount();
});
