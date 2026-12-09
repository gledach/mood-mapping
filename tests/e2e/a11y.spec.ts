import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import fs from "node:fs";

// Automated WCAG 2.2 A/AA scan (axe) of every view and picker step, plus keyboard checks.
// Axe catches maybe a third of real issues; docs/ACCESSIBILITY.md lists the manual review.
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"];
const report: Record<string, unknown> = {};

async function scan(page: Page, name: string, include?: string) {
  let b = new AxeBuilder({ page }).withTags(TAGS)
    // the WebGL canvas is decorative-by-proxy: its content is mirrored in the list views and legend
    .exclude(".maplibregl-canvas");
  if (include) b = b.include(include);
  const r = await b.analyze();
  const issues = r.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.map((n) => n.target.join(" ")).slice(0, 5) }));
  report[`${test.info().project.name}:${name}`] = issues;
  expect.soft(issues, `${name}: ${JSON.stringify(issues, null, 1)}`).toEqual([]);
}

test.afterAll(() => {
  if (process.env.SHOTS_DIR) fs.writeFileSync(`${process.env.SHOTS_DIR}/axe-report-${Date.now()}.json`, JSON.stringify(report, null, 1));
});

async function ready(page: Page, url = "/") {
  await page.goto(url);
  await expect(page.locator("body")).toHaveAttribute("data-ready", "true", { timeout: 30_000 });
  await expect(page.locator("body")).toHaveAttribute("data-map-ready", "true", { timeout: 30_000 });
}

test("axe: views, picker steps, share dialog (EN and DE)", async ({ page }) => {
  const mobile = test.info().project.name === "mobile";
  for (const lang of ["en", "de"]) {
    await ready(page, `/?lang=${lang}`);
    await scan(page, `${lang}-map`);
    for (const tab of await page.getByRole("tab").all()) {
      await tab.click();
      await scan(page, `${lang}-tab-${await tab.getAttribute("aria-controls")}`);
    }
    await page.getByRole("tab").first().click();
    await page.locator(mobile ? "#open-picker-fab" : "#open-picker").click();
    const dlg = page.locator("#picker");
    await scan(page, `${lang}-picker-1`, "#picker");
    await dlg.locator('.step[data-step="1"] [data-next]').click();
    await scan(page, `${lang}-picker-2`, "#picker");
    await dlg.getByRole("radio").nth(4).click();
    await dlg.locator("#mood-next").click();
    await scan(page, `${lang}-picker-3`, "#picker");
    await dlg.locator('[data-submit], #submit-mood').first().click();
    await expect(page.locator("#reveal")).not.toBeEmpty();
    await scan(page, `${lang}-picker-reveal`, "#picker");
    await page.keyboard.press("Escape");
    await page.locator("#open-share").click();
    await page.waitForFunction(() => (document.querySelector("#download-card") as HTMLAnchorElement).href.startsWith("data:image/png"));
    await scan(page, `${lang}-share`, "#share");
    await page.keyboard.press("Escape");
  }
});

test("keyboard: picker opens with focus inside, mood radios use arrow keys, Escape returns focus", async ({ page }) => {
  test.skip(test.info().project.name === "mobile", "keyboard checks on desktop");
  await ready(page);
  const opener = page.locator("#open-picker");
  await opener.focus();
  await page.keyboard.press("Enter");
  const dlg = page.locator("#picker");
  await expect(dlg).toBeVisible();
  expect(await page.evaluate(() => !!document.activeElement?.closest("#picker"))).toBe(true);
  await dlg.locator('.step[data-step="1"] [data-next]').focus();
  await page.keyboard.press("Enter");
  const radios = dlg.getByRole("radio");
  await expect(radios).toHaveCount(10);
  await radios.first().focus();
  await page.keyboard.press("Space");
  await expect(radios.first()).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("ArrowRight");
  await expect(radios.nth(1)).toBeFocused();
  await expect(radios.nth(1)).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("ArrowDown");
  await expect(radios.nth(2)).toBeFocused();
  await page.keyboard.press("End");
  await expect(radios.nth(9)).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("ArrowRight");
  await expect(radios.nth(0)).toBeFocused();
  await expect(page.locator("#pick-status")).toHaveText("Step 2 of 4: Mood");
  // only one radio is in the tab order (roving tabindex)
  expect(await radios.evaluateAll((els) => els.filter((e) => e.getAttribute("tabindex") === "0").length)).toBe(1);
  // reasons: a third pick drops the oldest and says so
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  for (const r of ["Weather", "Friends", "Family"]) await dlg.getByRole("button", { name: r, exact: true }).click();
  await expect(page.locator("#pick-status")).toHaveText("Up to two reasons. Weather was removed.");
  await expect(dlg.getByRole("button", { name: "Weather", exact: true })).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Escape");
  await expect(dlg).toBeHidden();
  await expect(opener).toBeFocused();
  // tabs: arrow keys move between tabs
  const tabs = page.getByRole("tab");
  await tabs.first().focus();
  await page.keyboard.press("ArrowRight");
  await expect(tabs.nth(1)).toBeFocused();
  await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
});

test("live picker (?live=1) passes axe", async ({ page }) => {
  test.skip(!process.env.BASE_URL || !process.env.LIVE_E2E, "live mode needs a deployed `--env live` Worker (LIVE_E2E=1)");
  const mobile = test.info().project.name === "mobile";
  await page.goto("/?live=1");
  await expect(page.locator("body")).toHaveAttribute("data-live", "on", { timeout: 30_000 });
  await page.locator(mobile ? "#open-picker-fab" : "#open-picker").click();
  await scan(page, "live-picker-1", "#picker");
  const dlg = page.locator("#picker");
  await dlg.locator('.step[data-step="1"] [data-next]').click();
  await dlg.getByRole("radio").nth(2).click();
  await dlg.locator("#mood-next").click();
  await scan(page, "live-picker-3", "#picker");
});

test("embed widget passes axe", async ({ page }) => {
  for (const lang of ["en", "de"]) {
    await page.goto(process.env.LIVE_E2E ? `/embed/munich?lang=${lang}` : `/embed/munich/${lang === "de" ? "de/" : ""}`);
    await scan(page, `embed-${lang}`);
  }
});
