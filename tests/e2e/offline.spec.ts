import { test, expect } from "@playwright/test";

// Offline mode is opt-in (Privacy tab). Once on, the shell and the last snapshot open without a network.
test("offline mode: opt in, then the app shell (and last snapshot) open offline; turning off clears the cache", async ({ page, context }) => {
  const live = !!process.env.LIVE_E2E;
  const path = live ? "/?live=1&city=starnberg" : "/";
  await page.goto(path);
  await expect(page.locator("body")).toHaveAttribute("data-ready", "true", { timeout: 30_000 });
  expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0);

  await page.getByRole("tab", { name: "Privacy" }).click();
  await page.getByRole("button", { name: "Save for offline use" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-offline", "on", { timeout: 30_000 });
  await expect(page.getByRole("button", { name: /Turn off and delete the cache/ })).toBeVisible();

  // one online load under the service worker fills the runtime caches (incl. the snapshot)
  await page.reload();
  await expect(page.locator("body")).toHaveAttribute("data-ready", "true", { timeout: 30_000 });
  expect(await page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  if (live) await expect(page.locator("body")).toHaveAttribute("data-snapshots", "loaded", { timeout: 30_000 });
  await page.waitForTimeout(1000);

  await context.setOffline(true);
  await page.reload();
  await expect(page.locator("body")).toHaveAttribute("data-ready", "true", { timeout: 30_000 });
  await expect(page.locator("h1")).toBeVisible();
  if (live) {
    await expect(page.locator("body")).toHaveAttribute("data-snapshots", "loaded", { timeout: 30_000 });
    await expect(page.locator("#view-map .data-note")).not.toContainText("No live snapshot");
  }
  await page.waitForTimeout(1500);
  if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/${test.info().project.name}-13-offline.png` });
  await context.setOffline(false);

  await page.getByRole("tab", { name: "Privacy" }).click();
  await page.getByRole("button", { name: /Turn off and delete the cache/ }).click();
  await expect(page.locator("body")).toHaveAttribute("data-offline", "off");
  expect(await page.evaluate(async () => (await caches.keys()).filter((k) => k.startsWith("mm-")).length)).toBe(0);
  expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0);
});
