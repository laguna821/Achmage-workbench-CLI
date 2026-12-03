// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ProjectSourceDocument, ProposalMergePreview } from "@workbench/contracts";
import type { Api } from "../../api.ts";
import type { State } from "../../state.ts";
import { StaleProposal } from "../docs/StaleProposal.tsx";
import { ProjectSources } from "./ProjectSources.tsx";

afterEach(cleanup);

it("offers an expert's opened coffee-chat note as a source for the next paper", async () => {
  const api = { request: vi.fn(async () => ({ workId: "expert", artifactId: "kept", title: "커피챗.md", source: "## 내 말\n> 반례도 살핀다.", revision: 1, revisions: [1], sha256: "seen", decisions: [] })) } as unknown as Api;
  const state = { works: { follow: { id: "follow" }, expert: { id: "expert", expertHome: { expertId: "mft" }, title: "MFT 시니어" } },
    artifacts: { kept: { id: "kept", workId: "expert", format: "markdown", name: "커피챗.md" } } } as unknown as State;
  render(<ProjectSources api={api} state={state} workId="follow" openPin={null} clearPin={() => {}} adopt={vi.fn()} hold={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "다른 프로젝트의 원문과 판단 찾기" }));
  fireEvent.change(screen.getByLabelText("프로젝트"), { target: { value: "expert" } });
  expect(await screen.findByText("커피챗.md 원문 r1")).toBeTruthy();
  expect(api.request).toHaveBeenCalledWith("GET", "/api/projects/expert/source?artifactId=kept");
  expect(api.request).toHaveBeenCalledTimes(1);
});

it("reads an exact past note from the navigator, holds without writing, and adopts only the chosen source, judgment and reason", async () => {
  const doc: ProjectSourceDocument = { workId: "mft", artifactId: "paper", title: "MFT 논문.md", revision: 2, revisions: [1, 2], sha256: "hash",
    source: "정의\n이전 개념\n## 결정\n- 반례를 따로 읽었다", decisions: [{ line: 3, text: "반례를 따로 읽었다", done: false }] };
  const get = vi.fn(async () => doc);
  const api = { request: get } as unknown as Api;
  const state = { works: { follow: { id: "follow", title: "다음 논문" }, mft: { id: "mft", title: "MFT 논문" } }, artifacts: {} } as unknown as State;
  const adopt = vi.fn(async () => {});
  const hold = vi.fn(async () => {});
  const start = () => {
    fireEvent.click(screen.getByRole("button", { name: "다른 프로젝트의 원문과 판단 찾기" }));
    fireEvent.change(screen.getByLabelText("프로젝트"), { target: { value: "mft" } });
  };
  render(<ProjectSources api={api} state={state} workId="follow" openPin={null} clearPin={() => {}} adopt={adopt} hold={hold} />);
  start();
  await screen.findByLabelText("사용한 판");
  fireEvent.click(screen.getByRole("button", { name: "보류하고 닫기" }));
  expect(adopt).not.toHaveBeenCalled();
  expect(hold).not.toHaveBeenCalled();
  start();
  fireEvent.change(await screen.findByLabelText("채택하거나 보류하는 이유"), { target: { value: "다음 논문까지 기다린다." } });
  fireEvent.click(screen.getByRole("button", { name: "보류 이유만 남기기" }));
  await waitFor(() => expect(hold).toHaveBeenCalledWith("다음 논문까지 기다린다."));
  expect(adopt).not.toHaveBeenCalled();
  await screen.findByRole("button", { name: "다른 프로젝트의 원문과 판단 찾기" });
  start();
  await screen.findByLabelText("원문에서 찾기");
  fireEvent.change(screen.getByLabelText("원문에서 찾기"), { target: { value: "이전 개념" } });
  fireEvent.change(screen.getByLabelText("쓸 줄"), { target: { value: 2 } });
  fireEvent.change(screen.getByLabelText(/당시 판단/), { target: { value: 4 } });
  fireEvent.change(screen.getByLabelText("근거를 읽은 방식"), { target: { value: "interpretation" } });
  fireEvent.change(screen.getByLabelText("채택하거나 보류하는 이유"), { target: { value: "강의에서 사례와 대조한다." } });
  fireEvent.click(screen.getByRole("button", { name: "이 근거 채택" }));
  await waitFor(() => expect(adopt).toHaveBeenCalledTimes(1));
  expect(adopt).toHaveBeenCalledWith({ workId: "mft", artifactId: "paper", revision: 2, line: 2 }, { workId: "mft", artifactId: "paper", revision: 2, line: 4 }, "강의에서 사례와 대조한다.", "interpretation");
  expect(get.mock.calls.every((call) => (call as unknown[])[0] === "GET")).toBe(true);
});

it("shows the earlier applied edit and requires a choice for each overlapping region before merging", async () => {
  const preview: ProposalMergePreview = { revision: 2, fingerprint: "seen", suggested: "먼저 반영\n서로 다른 편집", conflicts: [{ start: 0, end: 1, base: "기준", current: "먼저 반영", proposed: "다른 제안" }] };
  const save = vi.fn(async () => {});
  render(<StaleProposal preview={preview} base="기준" current="먼저 반영" proposed="다른 제안" save={save} />);
  const button = screen.getByRole("button", { name: "대조한 변경 합치기" }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  fireEvent.click(screen.getByRole("radio", { name: /먼저 반영한 내용/ }));
  fireEvent.click(button);
  await waitFor(() => expect(save).toHaveBeenCalledWith(["current"]));
});
