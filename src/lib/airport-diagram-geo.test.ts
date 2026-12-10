import { describe, expect, it } from "vitest";
import { aroundRadiusM, labelRunwayEnds, makeProjector, normalizeOverpass, overpassAreaQuery, overpassAroundQuery, parseRunwayRef, simplify, type OverpassElement, type Pt } from "./airport-diagram-geo";

const anchor = { icao: "BIKF", lat: 63.985, lon: -22.605, size: 5 };
const proj = makeProjector(anchor.lat, anchor.lon);
const way = (tags: Record<string, string>, pts: Pt[]): OverpassElement => ({ type: "way", tags, geometry: pts.map(([x, y]) => ({ lat: anchor.lat + y / 110_540, lon: anchor.lon + x / (111_320 * Math.cos((anchor.lat * Math.PI) / 180)) })) });
const node = (aeroway: string, x: number, y: number): OverpassElement => ({ type: "node", tags: { aeroway }, lat: anchor.lat + y / 110_540, lon: anchor.lon + x / (111_320 * Math.cos((anchor.lat * Math.PI) / 180)) });

describe("runway designators", () => {
  it("parses pairs, suffixes and a single designator", () => {
    expect(parseRunwayRef("10/28")).toEqual(["10", "28"]);
    expect(parseRunwayRef("09L/27R")).toEqual(["09L", "27R"]);
    expect(parseRunwayRef("9")).toEqual(["09", "27"]);
    expect(parseRunwayRef("36L")).toEqual(["36L", "18R"]);
    expect(parseRunwayRef("XX")).toBeNull();
    expect(parseRunwayRef(undefined)).toBeNull();
    expect(parseRunwayRef("40/41")).toBeNull();
  });
  it("puts the designator at the end whose heading you fly when rolling from it", () => {
    expect(labelRunwayEnds([-1500, 0], [1500, 0], "10/28")).toEqual(["10", "28"]); // west end is 10 (flying east)
    expect(labelRunwayEnds([1500, 0], [-1500, 0], "10/28")).toEqual(["28", "10"]);
    expect(labelRunwayEnds([0, -1500], [0, 1500], "01/19")).toEqual(["01", "19"]); // south end is 01 (flying north)
    expect(labelRunwayEnds([0, 0], [10, 10], "")).toEqual([null, null]);
  });
});

describe("simplify", () => {
  it("keeps corners, drops collinear points, never recurses (long line)", () => {
    expect(simplify([[0, 0], [5, 0.2], [10, 0], [10, 10]], 1)).toEqual([[0, 0], [10, 0], [10, 10]]);
    const long: Pt[] = Array.from({ length: 50_000 }, (_, i) => [i, 0]);
    expect(simplify(long, 1)).toEqual([[0, 0], [49_999, 0]]);
  });
});

describe("normalizeOverpass", () => {
  const els: OverpassElement[] = [
    way({ aeroway: "runway", ref: "10/28", width: "60", surface: "asphalt" }, [[-1500, 0], [1500, 0]]),
    way({ aeroway: "runway", ref: "01/19" }, [[0, -1500], [0, 1500]]),
    way({ aeroway: "taxiway", ref: "A" }, [[-1000, 100], [-500, 100], [0, 100], [500, 300]]),
    way({ aeroway: "taxiway", ref: "A" }, [[0, 100], [0, 400]]),
    way({ aeroway: "taxiway", ref: "B" }, [[200, 100], [200, 600]]),
    way({ aeroway: "apron" }, [[300, 300], [600, 300], [600, 500], [300, 500], [300, 300]]),
    way({ aeroway: "helipad" }, [[700, 700], [710, 700], [710, 710], [700, 710], [700, 700]]),
    node("gate", 400, 350), node("gate", 420, 350), node("parking_position", 450, 380), node("parking_position", 460, 380), node("parking_position", 470, 380),
    way({ aeroway: "runway", ref: "09/27" }, [[40_000, 0], [43_000, 0]]), // 40 km away: other airfield, must be ignored
  ];
  const d = normalizeOverpass(els, anchor, "2026-12-10");
  it("builds runways with labelled ends, widths and lengths, longest first", () => {
    expect(d.src).toBe("osm");
    expect(d.rwy).toHaveLength(2);
    expect(d.rwy[0]).toMatchObject({ ref: "10/28", ends: ["10", "28"], w: 60, l: 3000, s: "asphalt" });
    expect(d.rwy[1]).toMatchObject({ ends: ["01", "19"], w: 45 }); // default width for size 5
  });
  it("counts taxiways by distinct ref, gates and stands, and drops far-away features", () => {
    expect(d.n).toEqual({ twy: 2, gate: 2, stand: 3 });
    expect(d.twy).toHaveLength(3);
    expect(d.apr).toHaveLength(1);
    expect(d.heli).toEqual([[705, 705]]);
    expect(Math.max(...d.bbox.map(Math.abs))).toBeLessThan(2_000);
  });
  it("is compact JSON (integers only)", () => {
    expect(JSON.stringify(d)).not.toMatch(/\d\.\d/);
    expect(JSON.stringify(d).length).toBeLessThan(2_500);
  });
  it("derives a centre-line from a runway mapped as a polygon", () => {
    const poly = way({ aeroway: "runway", ref: "09/27" }, [[-1000, -25], [1000, -25], [1000, 25], [-1000, 25], [-1000, -25]]);
    const r = normalizeOverpass([poly], anchor).rwy[0]!;
    expect(r.l).toBeGreaterThan(1990); expect(r.l).toBeLessThan(2010);
    expect(r.w).toBeGreaterThan(45); expect(r.w).toBeLessThan(55);
    expect(r.ends).toEqual(["09", "27"]);
  });
  it("marks a response without geometry as empty and a point-only airfield as empty too", () => {
    expect(normalizeOverpass([], anchor).src).toBe("empty");
    expect(normalizeOverpass([{ type: "node", lat: 1, lon: 1, tags: { aeroway: "aerodrome" } }], anchor).src).toBe("empty");
  });
  it("projects metres consistently with the anchor", () => {
    const [x, y] = proj(anchor.lat + 0.01, anchor.lon);
    expect(x).toBeCloseTo(0, 6); expect(y).toBeCloseTo(1105.4, 1);
  });
});

describe("queries", () => {
  it("only embeds a sanitised ICAO and bounds the radius", () => {
    expect(overpassAreaQuery('EN"VA; drop')).toContain('"icao"="ENVADROP"');
    expect(overpassAreaQuery("enva")).toContain('"icao"="ENVA"');
    expect(overpassAroundQuery(63.45, 10.92, 99_999)).toContain("around:6000,63.45000,10.92000");
    expect(aroundRadiusM(null)).toBeGreaterThanOrEqual(2000);
    expect(aroundRadiusM(30_000)).toBe(6000);
  });
});
