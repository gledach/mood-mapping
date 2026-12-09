import { test, expect } from "@playwright/test";
import { writeFileSync } from "node:fs";

// DEMO build: cards, link previews and embeds are static files made at build time. No Worker, no API.
test.skip(!!process.env.LIVE_E2E, "demo build only (live mode has live-worker.spec.ts)");
const shots = process.env.SHOTS_DIR;

const pngSize = (b: Buffer) => ({ w: b.readUInt32BE(16), h: b.readUInt32BE(20) });

test("pre-rendered cards: a PNG per city, language and format, with the right sizes", async ({ request }) => {
  test.skip(test.info().project.name !== "desktop", "one run is enough");
  const sizes = { x: [1200, 630], square: [1080, 1080], portrait: [1080, 1350] } as const;
  for (const city of ["munich", "starnberg"]) for (const lang of ["en", "de"]) for (const [fmt, [w, h]] of Object.entries(sizes)) {
    const r = await request.get(`/card/${city}-${lang}-${fmt}.png`);
    expect(r.status(), `${city}-${lang}-${fmt}`).toBe(200);
    expect(r.headers()["content-type"]).toBe("image/png");
    const body = await r.body();
    expect([...body.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(pngSize(body)).toEqual({ w, h });
    if (shots && fmt === "x" && lang === "de") writeFileSync(`${shots}/desktop-17-card-${city}-x-de.png`, body);
  }
});

test("Open Graph: the app and the per-city share pages point at the static cards", async ({ request, baseURL }) => {
  test.skip(test.info().project.name !== "desktop", "one run is enough");
  const home = await (await request.get("/")).text();
  expect(home).toMatch(/<meta property="og:image" content="[^"]+\/card\/munich-en-x\.png">/);
  expect(home).toContain('<meta name="twitter:card" content="summary_large_image">');
  const share = await (await request.get("/share/starnberg-de/")).text();
  expect(share).toContain('<html lang="de">');
  expect(share).toMatch(/<meta property="og:image" content="[^"]+\/card\/starnberg-de-x\.png">/);
  expect(share).toMatch(/<meta property="og:url" content="[^"]+\/share\/starnberg-de\/">/);
  expect(share).toContain('http-equiv="refresh" content="0;url=/?city=starnberg&amp;lang=de"');
  expect(baseURL).toBeTruthy();
});

test("share dialog hands out the static share link and a static embed snippet; the PNG download stays client-side", async ({ page }) => {
  await page.goto("/?lang=de&open=share");
  await expect(page.locator("#share")).toBeVisible({ timeout: 30_000 });
  await page.waitForFunction(() => (document.querySelector("#download-card") as HTMLAnchorElement).href.startsWith("data:image/png"));
  await expect(page.locator("#share-link")).toHaveValue(/\/share\/munich-de\/$/);
  await expect(page.locator("#embed-code")).toHaveValue(/src="[^"]+\/embed\/munich\/de\/"/);
});

test("embed: one first-party request, no cookies, no scripts, framable from an allowed site", async ({ page, context, baseURL }) => {
  const base = baseURL!.replace(/\/$/, "");
  // a different origin for the "news site" (Chrome blocks public → loopback frames, so locally use 127.0.0.1 vs localhost)
  // deployed: an allowed foreign origin; locally no foreign origin is on the allowlist, so use the app's own origin ('self')
  const host = /localhost/.test(base) ? base : "https://gledach.de";
  const mobile = test.info().project.name === "mobile";
  // Chrome's Local Network Access check blocks frames between loopback origins unless the "news site" is granted it
  await page.route(`${host}/artikel`, (r) => r.fulfill({
    contentType: "text/html",
    body: `<!doctype html><html lang="de"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="font-family:Georgia;margin:24px;max-width:700px;background:#fff">
      <h1>Lokalnachrichten</h1><p>Wie geht es der Stadt heute?</p>
      <iframe src="${base}/embed/munich/de/" title="So fühlt sich München – Mood Mapping" width="100%" height="${mobile ? 520 : 330}" style="border:0;max-width:640px" loading="lazy" referrerpolicy="no-referrer"></iframe>
      </body></html>`,
  }));
  const requests: string[] = [];
  page.on("request", (r) => requests.push(r.url()));
  await page.goto(`${host}/artikel`);
  const frame = page.frameLocator("iframe");
  await expect(frame.getByRole("heading", { name: "So fühlt sich München" })).toBeVisible({ timeout: 30_000 });
  await expect(frame.getByRole("link", { name: "Zur Stimmungskarte" })).toHaveAttribute("target", "_blank");
  await expect(frame.locator("body")).toContainText("Demodaten");
  expect(requests.filter((u) => !u.startsWith(host) && !u.startsWith(base))).toEqual([]);
  expect(requests.filter((u) => u.startsWith(`${base}/embed/`))).toHaveLength(1);
  expect(await context.cookies()).toEqual([]);
  if (shots) await page.screenshot({ path: `${shots}/${test.info().project.name}-16-embed-de.png`, fullPage: true });
});

test("demo mode never calls an API, even with ?live=1", async ({ page }) => {
  const calls: string[] = [];
  page.on("request", (r) => { if (new URL(r.url()).pathname.startsWith("/api/") || r.url().includes("challenges.cloudflare.com")) calls.push(r.url()); });
  await page.goto("/?live=1");
  await expect(page.locator("body")).toHaveAttribute("data-ready", "true", { timeout: 30_000 });
  await expect(page.locator("body")).not.toHaveAttribute("data-live", /.+/);
  await page.waitForTimeout(1500);
  expect(calls).toEqual([]);
});

test("embed: a site outside the allowlist cannot frame it; the app itself cannot be framed at all", async ({ page, context, baseURL, request }) => {
  const base = baseURL!.replace(/\/$/, "");
  const blocked = /localhost/.test(base) ? base.replace("localhost", "127.0.0.1") : "https://news.example";
  const csp = (await request.get("/embed/munich/de/")).headers()["content-security-policy"];
  expect(csp).toContain("frame-ancestors 'self' https://moodmap.apsolut.dev https://*.apsolut.dev https://gledach.de");
  expect(csp).not.toContain("frame-ancestors *");
  expect((await request.get("/")).headers()["content-security-policy"]).toContain("frame-ancestors 'none'");

  if (blocked.startsWith("http://")) await context.grantPermissions(["local-network-access" as never], { origin: blocked });
  await page.route(`${blocked}/x`, (r) => r.fulfill({
    contentType: "text/html",
    body: `<!doctype html><body><iframe id="e" src="${base}/embed/munich/"></iframe><iframe id="a" src="${base}/"></iframe></body>`,
  }));
  const violations: string[] = [];
  page.on("console", (m) => { if (/frame-ancestors|Content Security Policy/i.test(m.text())) violations.push(m.text()); });
  await page.goto(`${blocked}/x`, { waitUntil: "load" });
  await page.waitForTimeout(2500);
  const framed = page.frames().map((f) => f.url());
  expect(framed.some((u) => u.startsWith(`${base}/embed/`)), `embed framed by ${blocked}: ${framed}`).toBe(false);
  expect(framed.some((u) => u === `${base}/`), `app framed by ${blocked}`).toBe(false);
  expect(violations.length).toBeGreaterThan(0);
});

test("tiles: same-origin and allowed sites get ranges, other sites are refused", async ({ request, baseURL }) => {
  const base = baseURL!.replace(/\/$/, "");
  const range = { range: "bytes=0-16383" };
  const ok = async (extra: Record<string, string>) => (await request.get("/tiles/region.pmtiles", { headers: { ...range, ...extra } })).status();
  expect(await ok({ "sec-fetch-site": "same-origin" })).toBe(206);
  expect(await ok({ referer: `${base}/` })).toBe(206);
  expect(await ok({ "sec-fetch-site": "cross-site", referer: "https://gledach.de/artikel" })).toBe(206);
  expect(await ok({ "sec-fetch-site": "cross-site", origin: "https://www.aleksandarperisic.com" })).toBe(206);
  expect(await ok({ "sec-fetch-site": "cross-site", referer: "https://hotlinker.example/" })).toBe(403);
  expect(await ok({ origin: "https://hotlinker.example" })).toBe(403);
  expect(await ok({ "sec-fetch-site": "cross-site" })).toBe(403);
});
