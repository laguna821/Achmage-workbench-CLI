import assert from "node:assert/strict";
import type { Locator, Page } from "playwright-core";
import type { AppUpdateStatus } from "@workbench/contracts";

// The released settings rail and sheet share these controls between the desktop WebView2 and local web UI.
export async function openUpdateSettings(page: Page) {
  const rail = page.locator('button[data-rail="settings"]');
  const skip = page.getByRole("button", { name: "나중에 설정", exact: true });
  await Promise.race([rail.waitFor(), skip.waitFor()]);
  // Onboarding and the underlying rail can render in the same frame.
  await rail.click({ timeout: 1200 }).catch(async () => {
    if (await skip.isVisible()) await skip.click();
    await rail.click();
  });
  await page.locator('button[data-section="about"]').click();
  const row = page.locator(".settings-pane .update-row");
  await row.waitFor();
  return row;
}

export async function clickUpdate(page: Page, row: Locator, label: string, action: "check" | "install"): Promise<AppUpdateStatus> {
  const response = page.waitForResponse(reply => {
    const request = reply.request();
    return new URL(reply.url()).pathname === "/api/host/app-update" && request.method() === "POST" && request.postDataJSON()?.action === action;
  }, { timeout: 60_000 });
  const [reply] = await Promise.all([response, row.getByRole("button", { name: label, exact: true }).click()]);
  assert.equal(reply.status(), 200, action);
  return await reply.json() as AppUpdateStatus;
}
