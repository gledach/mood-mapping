import { describe, it, expect } from "vitest";
import { detectLang, dictionaries, tr, moodName, cityName, fmtN } from "../../src/i18n";
import { MOODS } from "../../src/config";

describe("i18n", () => {
  it("has every key in both languages, with the same placeholders", () => {
    const { en, de } = dictionaries();
    expect(Object.keys(de).sort()).toEqual(Object.keys(en).sort());
    const ph = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join(",");
    for (const k of Object.keys(en) as (keyof typeof en)[]) {
      expect(ph(de[k]), k).toBe(ph(en[k]));
      expect(de[k].trim().length, k).toBeGreaterThan(0);
    }
  });

  it("picks ?lang first, then the browser's languages, then English", () => {
    expect(detectLang("de", ["en-US"])).toBe("de");
    expect(detectLang("en", ["de-DE"])).toBe("en");
    expect(detectLang(null, ["de-AT", "en"])).toBe("de");
    expect(detectLang(null, ["fr-FR", "de"])).toBe("de");
    expect(detectLang("xx", ["fr-FR"])).toBe("en");
    expect(detectLang(null, [])).toBe("en");
  });

  it("fills placeholders and localises names and numbers", () => {
    expect(tr("de", "mostly", { mood: "ruhig" })).toBe("Überwiegend ruhig");
    expect(tr("en", "nShares", { n: "1,234" })).toBe("1,234 shares");
    expect(cityName("munich", "de")).toBe("München");
    expect(cityName("munich", "en")).toBe("Munich");
    expect(fmtN(12345.4, "de")).toBe("12.345");
    for (let i = 0; i < MOODS.length; i++) expect(moodName(i, "en")).toBe(MOODS[i].name);
  });
});
