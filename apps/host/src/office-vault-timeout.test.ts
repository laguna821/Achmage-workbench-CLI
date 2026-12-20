import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { takeGatewayTicket } from "./gateway-env.ts";
import { nativeOfficeVault, OfficeVault, vaultStatus } from "./office-vault.ts";

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
const fakeHelper = () => Object.assign(new EventEmitter(), {
  stdin: new PassThrough(), stdout: new PassThrough(), kill: vi.fn(),
});
let helper: ReturnType<typeof fakeHelper>;
vi.mock("node:child_process", () => ({ spawn: () => helper }));

function vaultOn(os: NodeJS.Platform) {
  Object.defineProperty(process, "platform", { ...platform, value: os });
  return new OfficeVault("fixture", nativeOfficeVault("fixture", "test-helper"));
}

function answer(result: object) {
  helper.stdout.write(JSON.stringify(result));
  helper.emit("close", 0);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("WORKBENCH_GATEWAY_TICKET", "stdin");
  takeGatewayTicket((_, line) => line.write("ab".repeat(32) + "\n"));
  helper = fakeHelper();
});
afterEach(() => {
  Object.defineProperty(process, "platform", platform);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("Keychain approvals", () => {
  it.each([18, 36])("accepts approval after %i seconds and shares one manual Mac retry", async (seconds) => {
    const vault = vaultOn("darwin");
    const result = vault.retry(0);
    expect(vault.retry(0)).toBe(result);
    await vi.advanceTimersByTimeAsync(seconds * 1_000);
    answer({ ok: true, id: "c".repeat(32), key: Buffer.alloc(32, 7).toString("base64") });
    expect(await result).toEqual({ state: "open", reason: null, message: null });
    expect(await vault.sealFor("channel", "fixture")).toMatch(/^sealed:/);
    vault.close();
  });

  it("bounds a manual Mac retry at two minutes and explains the timeout", async () => {
    const result = vaultOn("darwin").retry(0);
    await vi.advanceTimersByTimeAsync(119_999);
    expect(vaultStatus().state).toBe("unknown");
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toMatchObject({ state: "refused", reason: "vault_timeout", message: expect.stringMatching(/시간.*초과.*다시 시도/) });
    expect(helper.kill).toHaveBeenCalledOnce();
  });

  it.each(["darwin", "win32", "linux"] as const)("keeps a 15 s limit for %s startup or non-Mac retry", async (os) => {
    const vault = vaultOn(os);
    const result = os === "darwin" ? vault.register() : vault.retry(0);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(helper.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toMatchObject({ state: "refused", reason: "vault_timeout" });
    expect(helper.kill).toHaveBeenCalledOnce();
  });

  it("keeps an actual keyring refusal distinct from a timeout", async () => {
    const result = vaultOn("darwin").retry(0);
    await vi.advanceTimersByTimeAsync(10);
    answer({ ok: false, error: "vault_unavailable" });
    expect(await result).toMatchObject({ state: "refused", reason: "vault_unavailable", message: expect.stringContaining("잠금") });
  });
});
