import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import demo from "../../worker/demo";
import type { Env } from "../../worker/env";

const E = env as unknown as Env;
const call = (path: string, init?: RequestInit) => demo.fetch(new Request("https://demo.example" + path, init), { TILES: E.TILES });

describe("demo Worker (the only code that runs in the free-plan deployment)", () => {
  it("serves PMTiles range reads from R2 with 206 + Content-Range", async () => {
    await E.TILES.put("region.pmtiles", new Uint8Array(Array.from({ length: 4096 }, (_, i) => i % 251)));
    const res = await call("/tiles/region.pmtiles", { headers: { range: "bytes=100-199" } });
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe("bytes 100-199/4096");
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    const body = new Uint8Array(await res.arrayBuffer());
    expect(body.length).toBe(100);
    expect(body[0]).toBe(100 % 251);
    const head = await call("/tiles/region.pmtiles", { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe("4096");
  });

  it("handles suffix ranges, missing objects and wrong methods", async () => {
    const suffix = await call("/tiles/region.pmtiles", { headers: { range: "bytes=-16" } });
    expect(suffix.status).toBe(206);
    expect((await suffix.arrayBuffer()).byteLength).toBe(16);
    expect((await call("/tiles/world.pmtiles")).status).toBe(404);
    expect((await call("/tiles/region.pmtiles", { method: "POST" })).status).toBe(405);
  });

  it("has no API, cards or embed routes: it answers 404 for everything else", async () => {
    for (const p of ["/api/config", "/api/mood", "/card/munich.png", "/embed/munich", "/"]) expect((await call(p)).status).toBe(404);
  });
});
