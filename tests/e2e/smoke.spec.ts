import { test, expect, type Page } from "@playwright/test";
import fs from "node:fs";

const SHOTS = process.env.SHOTS_DIR;
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.waitForTimeout(1200); // let tiles settle
  await page.screenshot({ path: `${SHOTS}/${test.info().project.name}-${name}.png` });
}

test.beforeEach(async ({ page }) => {
  const thirdParty: string[] = [];
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (!["data:", "blob:"].includes(u.protocol) && u.origin !== new URL(test.info().project.use.baseURL!).origin) thirdParty.push(r.url());
  });
  (page as any)._thirdParty = thirdParty;
  await page.goto("/");
  await expect(page.locator("body")).toHaveAttribute("data-ready", "true", { timeout: 30_000 });
  await expect(page.locator("body")).toHaveAttribute("data-map-ready", "true", { timeout: 30_000 });
  await page.waitForTimeout(2500);
});

test("map, picker flow, happy places, time filter, share card", async ({ page }) => {
  const mobile = test.info().project.name === "mobile";
  await expect(page.getByRole("heading", { name: "Mood Mapping" })).toBeVisible();
  await expect(page.locator("#legend")).toContainText("Happiness index");
  await expect(page.locator("#view-map .headline")).toContainText("Mostly");
  await shot(page, "01-heatmap");

  // picker flow
  await page.locator(mobile ? "#open-picker-fab" : "#open-picker").click();
  const dlg = page.locator("#picker");
  await expect(dlg).toBeVisible();
  await dlg.getByRole("button", { name: "Use my area (optional)" }).click();
  await expect(page.locator("#area-status")).toContainText("Your area: hex");
  await dlg.locator('.step[data-step="1"] [data-next]').click();
  await dlg.getByRole("radio", { name: /Calm/ }).click();
  await shot(page, "02-picker-mood");
  await dlg.locator("#mood-next").click();
  await dlg.getByRole("button", { name: /Park or outdoors/ }).click();
  await dlg.getByRole("button", { name: "Nature" }).click();
  await dlg.getByRole("button", { name: "Weather" }).click();
  await shot(page, "03-picker-context");
  await dlg.getByRole("button", { name: "Share my mood" }).click();
  await expect(page.locator("#reveal")).toContainText("feel calm");
  await shot(page, "04-picker-reveal");
  await dlg.getByRole("button", { name: "See the map" }).click();
  await expect(dlg).toBeHidden();

  // privacy payload has no coordinates
  await page.getByRole("tab", { name: "Privacy" }).click();
  const payload = await page.locator("pre.payload").innerText();
  expect(payload).toContain('"mood": "calm"');
  expect(payload).not.toMatch(/lat|lng|longitude|latitude/i);

  // happy places
  await page.getByRole("tab", { name: "Happy places" }).click();
  await expect(page.locator("#view-happy .rank").first()).toBeVisible();
  await expect(page.locator("#view-happy")).not.toContainText(/saddest places list(?!,)/i);
  if (mobile) await page.locator("#view-happy").scrollIntoViewIfNeeded();
  await shot(page, "05-happy-places");

  // time filter (back to the whole city first)
  await page.getByRole("button", { name: "Munich", exact: true }).click();
  await page.waitForTimeout(1800);
  await page.getByRole("button", { name: "Weekday mornings" }).click();
  await expect(page.locator("#when-summary")).toHaveText("Mon, Tue, Wed, Thu, Fri, 07:00–09:59");
  await page.getByRole("tab", { name: "City mood" }).click();
  await expect(page.locator("#legend")).toContainText("Merged into a wider area", { useInnerText: false } as any);
  if (mobile) await page.evaluate(() => window.scrollTo(0, 0));
  await shot(page, "06-time-filter");

  // share card
  await page.getByRole("button", { name: "Share card" }).click();
  await expect(page.locator("#share")).toBeVisible();
  await page.waitForFunction(() => (document.querySelector("#download-card") as HTMLAnchorElement).href.startsWith("data:image/png"));
  await expect(page.locator("#card-alt")).toHaveValue(/Munich feels mostly/);
  await shot(page, "07-share-card-x");
  await page.getByRole("button", { name: /Instagram/ }).click();
  await page.waitForFunction(() => (document.querySelector("#card") as HTMLCanvasElement).width === 1080);
  await shot(page, "08-share-card-square");
  const dl = page.waitForEvent("download");
  await page.locator("#download-card").click();
  expect((await dl).suggestedFilename()).toMatch(/mood-mapping-munich-square\.png/);
  await page.locator("#share [data-close]").click();

  // world view
  await page.getByRole("button", { name: "World", exact: true }).click();
  await expect(page.locator("#view-map")).toContainText("World view");
  await page.waitForTimeout(2500);
  await shot(page, "09-world");

  expect((page as any)._thirdParty, "no third-party requests").toEqual([]);
});

test("no cookies or storage are written", async ({ page, context }) => {
  expect(await context.cookies()).toEqual([]);
  const storage = await page.evaluate(() => [localStorage.length, sessionStorage.length]);
  expect(storage).toEqual([0, 0]);
});

test("MapLibre is lazy: the first-load scripts don't include the map chunk", async ({ page }) => {
  const html = await (await page.request.get("/")).text();
  const scripts = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1]);
  const preloads = [...html.matchAll(/<link[^>]+rel="modulepreload"[^>]+href="([^"]+)"/g)].map((m) => m[1]);
  expect(scripts.length).toBe(1);
  expect([...scripts, ...preloads].some((s) => /map-|maplibre/.test(s))).toBe(false);
  const entry = await (await page.request.get(scripts[0])).body();
  expect(entry.length).toBeLessThan(20_000);
});
