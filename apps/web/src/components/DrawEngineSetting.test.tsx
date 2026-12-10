// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DRAW_ENGINE_DEFAULT, type DrawEngineView } from "@workbench/contracts";
import { DrawEngineRows } from "./DrawEngineSetting.tsx";

afterEach(cleanup);

const view = (patch: Partial<DrawEngineView> = {}): DrawEngineView => ({ setting: { ...DRAW_ENGINE_DEFAULT }, able: { gemini: false, codex: true }, why: { gemini: "Gemini 사용이 꺼져 있어 Gemini로 그릴 수 없습니다." }, quota: null, ...patch });

describe("설정 › 그림을 그릴 엔진 (0.6.3 G3)", () => {
  it("shows the common value and each engine's, with engines that cannot draw unpickable and why", async () => {
    const request = vi.fn(async (method: string, _path: string, body?: { setting: Record<string, string> }) => (method === "GET" ? view() : view({ setting: { ...DRAW_ENGINE_DEFAULT, ...(body?.setting as object) } })));
    render(<DrawEngineRows api={{ request } as never} />);
    const common = await screen.findByRole("radiogroup", { name: "그림을 그릴 엔진" });
    expect(within(common).getByRole("radio", { name: "자동" }).getAttribute("aria-checked")).toBe("true");
    expect((within(common).getByRole("radio", { name: "Gemini" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("radiogroup", { name: "Claude 대화의 그림 엔진" })).toBeTruthy();
    expect(screen.getByRole("radiogroup", { name: "Codex 대화의 그림 엔진" })).toBeTruthy();
    expect(screen.getByRole("radiogroup", { name: "Gemini 대화의 그림 엔진" })).toBeTruthy();
    expect(screen.getByText(/Gemini 사용이 꺼져 있어/)).toBeTruthy();
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Claude 대화의 그림 엔진" })).getByRole("radio", { name: "Codex" }));
    expect(request).toHaveBeenLastCalledWith("PUT", "/api/draw-engine", { setting: { ...DRAW_ENGINE_DEFAULT, claude: "codex" } });
  });

  it("says the remaining Gemini quota when agy reports it", async () => {
    const request = vi.fn(async () => view({ able: { gemini: true, codex: true }, why: {}, quota: [{ name: "Weekly", remaining: 0.7, resetAt: null }] }));
    render(<DrawEngineRows api={{ request } as never} />);
    expect(await screen.findByText(/남은 Gemini 한도 70%/)).toBeTruthy();
  });
});
