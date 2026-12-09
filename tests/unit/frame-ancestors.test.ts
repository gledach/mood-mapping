import { describe, expect, it } from "vitest";
import { DEFAULT_FRAME_ANCESTORS, originAllowed, parseFrameAncestors, tileRequestAllowed } from "../../shared/frame-ancestors";

const list = parseFrameAncestors(undefined);

describe("embed frame-ancestors allowlist", () => {
  it("defaults to 'self' plus the approved sites", () => {
    expect(list).toEqual(["'self'", ...DEFAULT_FRAME_ANCESTORS]);
    expect(list.join(" ")).toBe("'self' https://moodmap.apsolut.dev https://*.apsolut.dev https://gledach.de https://www.gledach.de https://aleksandarperisic.com https://www.aleksandarperisic.com");
  });
  it("is configurable for forks and always keeps 'self'", () => {
    expect(parseFrameAncestors("https://news.example, https://*.news.example")).toEqual(["'self'", "https://news.example", "https://*.news.example"]);
    expect(parseFrameAncestors("'self' *")).toEqual(["'self'", ...DEFAULT_FRAME_ANCESTORS]); // "*" never allowed
    expect(() => parseFrameAncestors("https://ok.example; script-src *")).toThrow();
    expect(() => parseFrameAncestors("http://insecure.example")).toThrow();
  });
  it("matches exact origins and subdomain wildcards, not the apex or lookalikes", () => {
    expect(originAllowed("https://gledach.de", list)).toBe(true);
    expect(originAllowed("https://www.aleksandarperisic.com", list)).toBe(true);
    expect(originAllowed("https://blog.apsolut.dev", list)).toBe(true);
    expect(originAllowed("https://a.b.apsolut.dev", list)).toBe(true);
    expect(originAllowed("https://apsolut.dev", list)).toBe(false);
    expect(originAllowed("https://evilapsolut.dev", list)).toBe(false);
    expect(originAllowed("http://gledach.de", list)).toBe(false);
    expect(originAllowed("https://gledach.de.evil.example", list)).toBe(false);
    expect(originAllowed("https://news.example", list)).toBe(false);
  });
});

const SELF = "https://moodmap.apsolut.dev";
const tile = (headers: Record<string, string>) => new Request(`${SELF}/tiles/region.pmtiles`, { headers });
const url = new URL(`${SELF}/tiles/region.pmtiles`);

describe("tile hotlink guard", () => {
  it("allows the app itself", () => {
    expect(tileRequestAllowed(tile({ "sec-fetch-site": "same-origin" }), url, list)).toBe(true);
    expect(tileRequestAllowed(tile({ "sec-fetch-site": "none" }), url, list)).toBe(true);
    expect(tileRequestAllowed(tile({ referer: `${SELF}/` }), url, list)).toBe(true);
  });
  it("allows the embed allowlist when it frames something that loads tiles", () => {
    expect(tileRequestAllowed(tile({ "sec-fetch-site": "cross-site", referer: "https://gledach.de/blog" }), url, list)).toBe(true);
    expect(tileRequestAllowed(tile({ origin: "https://www.aleksandarperisic.com" }), url, list)).toBe(true);
    expect(tileRequestAllowed(tile({ referer: "https://x.apsolut.dev/" }), url, list)).toBe(true);
  });
  it("rejects other sites", () => {
    expect(tileRequestAllowed(tile({ "sec-fetch-site": "cross-site", referer: "https://hotlinker.example/" }), url, list)).toBe(false);
    expect(tileRequestAllowed(tile({ origin: "https://hotlinker.example" }), url, list)).toBe(false);
    expect(tileRequestAllowed(tile({ "sec-fetch-site": "cross-site" }), url, list)).toBe(false);
    expect(tileRequestAllowed(tile({ origin: "null" }), url, list)).toBe(false);
  });
  it("requests without any metadata follow TILE_ALLOW_NO_ORIGIN", () => {
    expect(tileRequestAllowed(tile({}), url, list)).toBe(true);
    expect(tileRequestAllowed(tile({}), url, list, false)).toBe(false);
  });
});
