import { describe, expect, it } from "vitest";
import type { OverpassElement } from "./airport-diagram-geo";
import { dreselEndpoint, GLOBAL_OVERPASS, mirrorsFor, queryMirrors } from "./overpass-mirrors";

const el: OverpassElement[] = [{ type: "way", tags: { aeroway: "runway" }, geometry: [] }];

describe("dreselEndpoint (continent extract by position)", () => {
  it.each([
    ["KOKC", 35.39, -97.6, "/api-na/"], ["PHNL", 21.3, -157.9, "/api-na/"], ["ENVA", 63.46, 10.92, "/api/"], ["EPWA", 52.17, 20.97, "/api/"],
    ["SBGR", -23.43, -46.47, "/api-sa/"], ["MKJP", 17.94, -76.79, "/api-ca/"], ["FAOR", -26.14, 28.24, "/api-af/"], ["HKJK", -1.32, 36.93, "/api-af/"],
    ["VHHH", 22.31, 113.91, "/api-as/"], ["OMDB", 25.25, 55.36, "/api-as/"], ["YSSY", -33.95, 151.18, "/api-oc/"], ["NZAA", -37.01, 174.79, "/api-oc/"],
  ])("%s", (_icao, lat, lon, part) => { expect(dreselEndpoint(lat, lon)).toContain(`ovp.dresel.systems${part}interpreter`); });
  it("returns null for nonsense coordinates", () => { expect(dreselEndpoint(Number.NaN, 0)).toBeNull(); });
});

describe("mirrorsFor", () => {
  it("puts the continent extract first, then the global instances, overpass-api.de last", () => {
    const m = mirrorsFor(35.39, -97.6);
    expect(m.map(x => x.url)).toEqual(["https://ovp.dresel.systems/api-na/interpreter", ...GLOBAL_OVERPASS]);
    expect(m.map(x => x.regional)).toEqual([true, false, false, false]);
    expect(m.at(-1)!.url).toContain("overpass-api.de");
  });
  it("OVERPASS_URLS replaces the defaults (https only) and still marks dresel as regional", () => {
    const m = mirrorsFor(63, 10, " http://evil.example/x, https://ovp.dresel.systems/api-na/interpreter ,https://a.example/api/interpreter");
    expect(m).toEqual([{ url: "https://ovp.dresel.systems/api-na/interpreter", regional: true }, { url: "https://a.example/api/interpreter", regional: false }]);
    expect(mirrorsFor(63, 10, "  ,http://x").length).toBe(4); // nothing usable → defaults
  });
});

describe("queryMirrors", () => {
  const m = [{ url: "https://r.example/i", regional: true }, { url: "https://g1.example/i", regional: false }, { url: "https://g2.example/i", regional: false }];
  it("takes the first non-empty answer and stops", async () => {
    const seen: string[] = [];
    expect(await queryMirrors(m, async u => { seen.push(u); return el; })).toBe(el);
    expect(seen).toHaveLength(1);
  });
  it("skips an empty continent extract but accepts an empty global answer (OSM really has nothing)", async () => {
    expect(await queryMirrors(m, async () => [])).toEqual([]);
    const seen: string[] = [];
    await queryMirrors(m, async u => { seen.push(u); return []; });
    expect(seen).toEqual(["https://r.example/i", "https://g1.example/i"]);
  });
  it("throws one error naming every mirror, and never answers 'empty' on regional evidence alone", async () => {
    await expect(queryMirrors(m, async u => { if (u.includes("r.example")) return []; throw new Error("HTTP 504"); }))
      .rejects.toThrow(/r\.example: nothing in this continent extract \| g1\.example: HTTP 504 \| g2\.example: HTTP 504/);
  });
});
