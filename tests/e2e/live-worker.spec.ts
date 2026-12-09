import { test, expect } from "@playwright/test";
import { writeFileSync } from "node:fs";

// LIVE MODE ONLY: server-rendered cards, OG tags and the embed widget rendered by the live Worker.
// The default demo serves pre-rendered static versions instead (see static-share.spec.ts).
test.skip(!process.env.BASE_URL || !process.env.LIVE_E2E, "live-mode Worker routes: needs a deployed `--env live` Worker (set BASE_URL and LIVE_E2E=1)");
const BASE = (process.env.BASE_URL ?? "").replace(/\/$/, "");
const shots = process.env.SHOTS_DIR;

test("embed: one first-party request, no cookies, no scripts, framable from a news site", async ({ page, context }) => {
  const host = "https://news.example";
  await page.route(`${host}/**`, (r) => r.fulfill({
    contentType: "text/html",
    body: `<!doctype html><html lang="de"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="font-family:Georgia;margin:24px;max-width:700px;background:#fff">
      <h1>Lokalnachrichten</h1><p>Wie geht es der Stadt heute?</p>
      <iframe src="${BASE}/embed/munich?lang=de" title="So fühlt sich München – Mood Mapping" width="100%" height="${test.info().project.name === "mobile" ? 520 : 330}" style="border:0;max-width:640px" loading="lazy" referrerpolicy="no-referrer"></iframe>
      </body></html>`,
  }));
  const requests: string[] = [];
  page.on("request", (r) => requests.push(r.url()));
  await page.goto(`${host}/artikel`);
  const frame = page.frameLocator("iframe");
  await expect(frame.getByRole("heading", { name: "So fühlt sich München" })).toBeVisible({ timeout: 30_000 });
  await expect(frame.getByRole("link", { name: "Zur Stimmungskarte" })).toHaveAttribute("target", "_blank");
  const foreign = requests.filter((u) => !u.startsWith(host) && !u.startsWith(BASE));
  expect(foreign).toEqual([]);
  expect(requests.filter((u) => u.startsWith(BASE))).toHaveLength(1);
  expect(await context.cookies()).toEqual([]);
  if (shots) await page.screenshot({ path: `${shots}/${test.info().project.name}-16-embed-de.png`, fullPage: true });
});

test("share cards: PNG for each format, OG tags point at them", async ({ request }) => {
  test.skip(test.info().project.name !== "desktop", "one run is enough");
  for (const [city, fmt, lang] of [["munich", "x", "de"], ["starnberg", "x", "en"], ["munich", "portrait", "en"]]) {
    const r = await request.get(`${BASE}/card/${city}.png?format=${fmt}&lang=${lang}`);
    expect(r.status()).toBe(200);
    expect(r.headers()["content-type"]).toBe("image/png");
    expect(["seeded", "live", "collecting"]).toContain(r.headers()["x-card-kind"]);
    const body = await r.body();
    expect([...body.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    if (shots) writeFileSync(`${shots}/desktop-17-card-${city}-${fmt}-${lang}.png`, body);
  }
  const html = await (await request.get(`${BASE}/?city=starnberg&lang=de`)).text();
  expect(html).toContain(`<meta property="og:image" content="${BASE}/card/starnberg.png?lang=de">`);
  expect(html).toContain('<html lang="de"');
  expect((await request.get(`${BASE}/card/atlantis.png`)).status()).toBe(404);
});
