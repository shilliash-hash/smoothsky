import { describe, expect, it } from "vitest";
import { aroundRadiusM, labelRunwayEnds, makeProjector, mergeRunways, normalizeOverpass, overpassBboxQuery, parseRunwayRef, simplify, type OverpassElement, type Pt } from "./airport-diagram-geo";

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
  const box = (q: string) => { const m = /\[bbox:([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+)\]/.exec(q)!; return m.slice(1).map(Number) as [number, number, number, number]; };
  it("is a plain, short bounding-box query without around/area/relation/recursion", () => {
    const q = overpassBboxQuery(63.457, 10.924, 3146);
    expect(q).toMatch(/^\[out:json\]\[timeout:12\]\[bbox:/);
    expect(q).not.toMatch(/around|map_to_area|relation|>;|out body/);
    expect(q).toContain('way["aeroway"~"^(runway|taxiway|apron|helipad)$"]');
    expect(q).toContain('node["aeroway"~"^(gate|parking_position)$"]');
    expect(q.endsWith("out tags geom qt;")).toBe(true);
  });
  it("is symmetric in metres (longitude degrees widen with latitude) and bounded", () => {
    const [s, w, n, e] = box(overpassBboxQuery(63.457, 10.924, 3000));
    expect((n - s) * 110_540).toBeCloseTo(6000, -1);
    expect((e - w) * 111_320 * Math.cos((63.457 * Math.PI) / 180)).toBeCloseTo(6000, -1);
    const [s2, , n2] = box(overpassBboxQuery(0, 0, 99_999)); expect((n2 - s2) * 110_540).toBeCloseTo(14_000, -1);
    const [s3, , n3] = box(overpassBboxQuery(0, 0, 1)); expect((n3 - s3) * 110_540).toBeCloseTo(3000, -1);
  });
  it("stays inside valid coordinates near the poles and the date line", () => {
    const [s, w, n, e] = box(overpassBboxQuery(89.99, 179.99, 7000));
    expect(n).toBeLessThanOrEqual(90); expect(e).toBeLessThanOrEqual(180); expect(s).toBeGreaterThan(-90); expect(w).toBeGreaterThanOrEqual(-180);
  });
  it("bounds the catalogue-based radius", () => { expect(aroundRadiusM(null)).toBeGreaterThanOrEqual(2000); expect(aroundRadiusM(30_000)).toBe(6000); });
});

describe("runway merging (OSM splits one runway into several ways)", () => {
  const rw = (ref: string | null, x0: number, y0: number, x1: number, y1: number, w = 45) => ({ ref, ends: [null, null] as [string | null, string | null], a: [x0, y0, x1, y1] as [number, number, number, number], w, l: Math.round(Math.hypot(x1 - x0, y1 - y0)), s: "asphalt" });
  it("joins touching collinear pieces into one runway with labelled ends (the ENVA case: 2509 m + 246 m + 230 m)", () => {
    const out = mergeRunways([rw(null, 1240, 0, 1470, 0), rw("09/27", -1250, 0, 1240, 0), rw(null, -1496, 0, -1250, 0)]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ ref: "09/27", a: [-1496, 0, 1470, 0], l: 2966, w: 45, ends: ["09", "27"] });
  });
  it("is order independent, idempotent and tolerates a small gap", () => {
    const parts = [rw("09/27", -1250, 0, 1240, 0), rw(null, 1260, 3, 1470, 2)];
    const a = mergeRunways(parts), b = mergeRunways([...parts].reverse());
    expect(a).toHaveLength(1); expect(b).toEqual(a); expect(mergeRunways(a)).toEqual(a);
  });
  it("keeps crossings, parallel runways (09L/09R) and distant collinear fragments apart", () => {
    expect(mergeRunways([rw("10/28", -1500, 0, 1500, 0), rw("01/19", 0, -1500, 0, 1500)])).toHaveLength(2);
    expect(mergeRunways([rw("09L/27R", -1500, 0, 1500, 0), rw("09R/27L", -1500, 100, 1500, 100)])).toHaveLength(2);
    expect(mergeRunways([rw("09/27", -1500, 0, 0, 0), rw("09/27", 500, 0, 1500, 0)])).toHaveLength(2); // 500 m gap = a different strip
  });
  it("normalizeOverpass returns the merged runway and stays within the catalogue plausibility", () => {
    const d = normalizeOverpass([
      way({ aeroway: "runway", ref: "09/27", width: "45" }, [[-1250, 0], [1240, 0]]),
      way({ aeroway: "runway" }, [[1240, 0], [1470, 0]]), way({ aeroway: "runway" }, [[-1496, 0], [-1250, 0]]),
    ], anchor);
    expect(d.rwy).toHaveLength(1); expect(d.rwy[0]).toMatchObject({ ends: ["09", "27"] });
    expect(d.rwy[0]!.l).toBeGreaterThan(2960); expect(d.rwy[0]!.l).toBeLessThan(2972);
  });
});
