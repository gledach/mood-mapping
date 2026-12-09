import { test, expect } from "@playwright/test";

// LIVE MODE ONLY. Live API flow: needs the deployed live Worker (BASE_URL, LIVE_E2E=1). Uses Cloudflare's always-pass Turnstile test key on preview.
// A unique user agent per run gives a fresh salted-hash limiter key, so reruns don't hit the 3 h cooldown.
test.skip(!process.env.BASE_URL || !process.env.LIVE_E2E, "live API tests need a deployed `--env live` Worker (set BASE_URL and LIVE_E2E=1)");
test.use({ userAgent: `MoodMappingE2E/${Date.now()}-${Math.random().toString(36).slice(2)} Chrome` });

test("live mode: submit through Turnstile, then the server-side cooldown applies", async ({ page }) => {
  const mobile = test.info().project.name === "mobile";
  await page.goto("/?live=1");
  await expect(page.locator("body")).toHaveAttribute("data-live", "on", { timeout: 30_000 });
  await expect(page.locator(".tag")).toContainText("live data where a city has enough shares");

  const open = async () => page.locator(mobile ? "#open-picker-fab" : "#open-picker").click();
  await open();
  const dlg = page.locator("#picker");
  await dlg.getByRole("button", { name: "Starnberg" }).click();
  await dlg.locator('.step[data-step="1"] [data-next]').click();
  await dlg.getByRole("radio", { name: /Content/ }).click();
  await dlg.locator("#mood-next").click();
  await dlg.getByRole("button", { name: /Park or outdoors/ }).click();
  await dlg.getByRole("button", { name: "Nature" }).click();
  await expect(page.locator("#turnstile-box")).toHaveAttribute("data-token", "ready", { timeout: 30_000 });

  const resp = page.waitForResponse((r) => r.url().endsWith("/api/mood") && r.request().method() === "POST");
  await dlg.getByRole("button", { name: "Share my mood" }).click();
  const r = await resp;
  expect(r.status()).toBe(200);
  const sent = JSON.parse(r.request().postData() ?? "{}");
  expect(Object.keys(sent).sort()).toEqual(["cell", "city", "mood", "place_type", "reasons", "turnstile_token"]);
  expect(sent).toMatchObject({ city: "starnberg", mood: "content", place_type: "park", reasons: ["nature"] });
  await expect(page.locator("#reveal-note")).toContainText("Counted on the server");
  if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/${test.info().project.name}-10-live-submitted.png` });
  await dlg.getByRole("button", { name: "See the map" }).click();

  // reopen: the cooldown comes from the server (nothing stored on the device)
  await open();
  await dlg.getByRole("button", { name: "Starnberg" }).click();
  await dlg.locator('.step[data-step="1"] [data-next]').click();
  await dlg.getByRole("radio", { name: /Calm/ }).click();
  await dlg.locator("#mood-next").click();
  await expect(page.locator("#live-note")).toContainText("You can share again at");
  await expect(dlg.getByRole("button", { name: "Share my mood" })).toBeDisabled();
  if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/${test.info().project.name}-11-live-cooldown.png` });

  expect(await page.context().cookies(page.url())).toEqual([]);
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
});

test("API rejects cross-origin and free-text submissions", async ({ request, baseURL }) => {
  const cross = await request.post("/api/mood", { headers: { origin: "https://evil.example" }, data: { city: "munich", mood: "calm", turnstile_token: "x" } });
  expect(cross.status()).toBe(403);
  const free = await request.post("/api/mood", { headers: { origin: baseURL! }, data: { city: "munich", mood: "calm", comment: "hi", turnstile_token: "x" } });
  expect(free.status()).toBe(400);
  expect((await free.json()).error).toBe("unknown_field");
});

test("live snapshots: a city below the threshold falls back to preview data with a clear notice", async ({ page, request }) => {
  const api = await request.get("/api/snapshot/starnberg");
  expect(api.status()).toBe(200);
  expect(api.headers()["cache-control"]).toContain("max-age=60");
  const snap = await api.json();
  expect(snap.schema).toBe(2);
  expect(snap.version).toMatch(/^\d{8}T\d{4}Z$/);
  if (snap.status === "collecting") {
    expect(snap.windows).toEqual({});
    expect(snap.needed).toBeGreaterThan(0);
  }
  expect((await request.get("/api/snapshot/atlantis")).status()).toBe(404);

  await page.goto("/?live=1&city=starnberg");
  await expect(page.locator("body")).toHaveAttribute("data-snapshots", "loaded", { timeout: 30_000 });
  const note = page.locator("#view-map .data-note");
  if (snap.status === "collecting") await expect(note).toContainText(`${snap.needed.toLocaleString("en")} more shares until its live map opens`);
  else await expect(note).toContainText("Live data");
  await expect(page.locator("body")).toHaveAttribute("data-map-ready", "true", { timeout: 30_000 });
  await page.waitForTimeout(2000);
  if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/${test.info().project.name}-12-live-collecting.png` });
});
