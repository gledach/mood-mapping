import { test, expect } from "@playwright/test";

test.describe("German from the browser language", () => {
  test.use({ locale: "de-DE" });
  test("detects German, switches to English via the URL only, stores nothing", async ({ page, context }) => {
    await page.goto("/");
    await expect(page.locator("body")).toHaveAttribute("data-ready", "true", { timeout: 30_000 });
    await expect(page.locator("html")).toHaveAttribute("lang", "de");
    await expect(page.getByRole("tab", { name: "Stadtstimmung" })).toBeVisible();
    await expect(page.locator("#view-map .headline")).toContainText("Überwiegend");
    await expect(page.locator('[data-place="munich"]')).toHaveText("München");
    await expect(page.locator("body")).toHaveAttribute("data-map-ready", "true", { timeout: 30_000 });
    await page.waitForTimeout(1500);
    if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/${test.info().project.name}-14-de.png` });

    const mobile = test.info().project.name === "mobile";
    await page.locator(mobile ? "#open-picker-fab" : "#open-picker").click();
    await page.locator('#picker .step[data-step="1"] [data-next]').click();
    await expect(page.getByRole("radio", { name: /Gelassen/ })).toBeVisible();
    if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/${test.info().project.name}-15-de-picker.png` });
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "Switch to English" }).click();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    expect(new URL(page.url()).searchParams.get("lang")).toBe("en");
    await expect(page.getByRole("tab", { name: "City mood" })).toBeVisible();
    await expect(page.locator('[data-place="munich"]')).toHaveText("Munich");
    expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
    expect(await context.cookies()).toEqual([]);
  });
});

test("?lang=de wins over an English browser", async ({ page }) => {
  await page.goto("/?lang=de");
  await expect(page.locator("body")).toHaveAttribute("data-ready", "true", { timeout: 30_000 });
  await expect(page.locator("html")).toHaveAttribute("lang", "de");
  await expect(page.getByRole("button", { name: "Wie fühlst du dich?" }).first()).toBeVisible();
});
