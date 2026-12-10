import { describe, expect, it } from "vitest";
import { normalizeOverpass, type OverpassElement } from "./airport-diagram-geo";
import { MAX_DIAGRAM_BYTES, validateClientDiagram } from "./airport-diagram-validate";

const anchor = { icao: "ENVA", lat: 63.457, lon: 10.924, size: 5, longest_runway_ft: 9022 };
const k = Math.cos((anchor.lat * Math.PI) / 180) * 111_320;
const way = (tags: Record<string, string>, pts: [number, number][]): OverpassElement => ({ type: "way", tags, geometry: pts.map(([x, y]) => ({ lat: anchor.lat + y / 110_540, lon: anchor.lon + x / k })) });
// what a browser really produces: the same normalizer the Worker uses
const real = () => JSON.parse(JSON.stringify(normalizeOverpass([
  way({ aeroway: "runway", ref: "09/27", width: "45", surface: "asphalt" }, [[-1375, 0], [1375, 0]]),
  way({ aeroway: "taxiway", ref: "A" }, [[-1000, 100], [0, 100], [500, 300]]),
  way({ aeroway: "apron" }, [[300, 300], [600, 300], [600, 500], [300, 500], [300, 300]]),
], anchor, "2020-01-01"))) as Record<string, unknown>;
const run = (d: unknown) => validateClientDiagram(d, anchor, "2026-12-10");

describe("validateClientDiagram", () => {
  it("accepts a genuine browser bake, sets baked_at itself and recomputes the bbox", () => {
    const d = real(); d["baked_at"] = "1999-01-01"; d["bbox"] = [0, 0, 1, 1];
    const r = run(d);
    expect(r.ok).toBe(true);
    if (r.ok) { expect(r.diagram.baked_at).toBe("2026-12-10"); expect(r.diagram.bbox[0]).toBeLessThanOrEqual(-1375); expect(r.diagram.rwy[0]).toMatchObject({ ends: ["09", "27"], l: 2750 }); }
  });
  it("drops unknown keys and never lets extra data through", () => {
    const d = real(); d["evil"] = "<script>"; (d["rwy"] as Record<string, unknown>[])[0]!["x"] = 1;
    const r = run(d);
    expect(r.ok && JSON.stringify(r.diagram)).not.toMatch(/evil|script|"x"/);
  });
  it.each([
    ["wrong airport", (d: Record<string, unknown>) => { d["icao"] = "ENGM"; }],
    ["src not osm", (d: Record<string, unknown>) => { d["src"] = "schematic"; }],
    ["no runways", (d: Record<string, unknown>) => { d["rwy"] = []; }],
    ["non-integer coordinate", (d: Record<string, unknown>) => { (d["twy"] as { p: number[] }[])[0]!.p[0] = 1.5; }],
    ["coordinate out of range", (d: Record<string, unknown>) => { (d["twy"] as { p: number[] }[])[0]!.p[0] = 99_999; }],
    ["NaN as null", (d: Record<string, unknown>) => { (d["apr"] as number[][])[0]![0] = NaN; }],
    ["odd point array", (d: Record<string, unknown>) => { (d["apr"] as number[][])[0]!.push(1); }],
    ["runway length lies about its endpoints", (d: Record<string, unknown>) => { (d["rwy"] as { l: number }[])[0]!.l = 5000; }],
    ["runway far longer than the catalogue", (d: Record<string, unknown>) => { const r = (d["rwy"] as { a: number[]; l: number }[])[0]!; r.a = [-4000, 0, 4000, 0]; r.l = 8000; }],
    ["runway much shorter than the catalogue", (d: Record<string, unknown>) => { const r = (d["rwy"] as { a: number[]; l: number }[])[0]!; r.a = [-500, 0, 500, 0]; r.l = 1000; }],
    ["bad designator", (d: Record<string, unknown>) => { (d["rwy"] as { ends: unknown[] }[])[0]!.ends = ["99", "27"]; }],
    ["script in a taxiway name", (d: Record<string, unknown>) => { (d["twy"] as { r: string }[])[0]!.r = "<img onerror=x>"; }],
    ["too many runways", (d: Record<string, unknown>) => { d["rwy"] = Array.from({ length: 13 }, () => (d["rwy"] as unknown[])[0]); }],
    ["too many taxiways", (d: Record<string, unknown>) => { d["twy"] = Array.from({ length: 601 }, () => (d["twy"] as unknown[])[0]); }],
    ["too many points", (d: Record<string, unknown>) => { d["apr"] = Array.from({ length: 30 }, () => new Array(1000).fill(5)); }],
    ["bad counters", (d: Record<string, unknown>) => { d["n"] = { twy: -1, gate: 0, stand: 0 }; }],
    ["wrong version", (d: Record<string, unknown>) => { d["v"] = 2; }],
  ])("rejects: %s", (_name, mutate) => { const d = real(); mutate(d); expect(run(d).ok).toBe(false); });
  it("rejects non-objects", () => { for (const x of [null, 1, "x", [], undefined]) expect(run(x).ok).toBe(false); });
  it("skips the catalogue check when the catalogue has no runway length", () => {
    const d = real(); const r = (d["rwy"] as { a: number[]; l: number }[])[0]!; r.a = [-500, 0, 500, 0]; r.l = 1000;
    expect(validateClientDiagram(d, { icao: "ENVA" }, "2026-12-10").ok).toBe(true);
  });
  it("a realistic payload is far below the 150 KB limit", () => { expect(JSON.stringify(real()).length).toBeLessThan(MAX_DIAGRAM_BYTES / 20); });
});
