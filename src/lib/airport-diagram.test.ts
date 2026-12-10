import { describe, expect, it } from "vitest";
import { DIAGRAM_TTL, diagramView, isDiagram, niceScale, readCachedDiagram, runwayTitle, schematicDiagram, writeCachedDiagram, type StorageLike } from "./airport-diagram";
import type { Diagram } from "./airport-diagram-geo";

const mem = (): StorageLike & { data: Map<string, string> } => { const data = new Map<string, string>(); return { data, getItem: k => data.get(k) ?? null, setItem: (k, v) => { data.set(k, v); }, removeItem: k => { data.delete(k); } }; };
const osm = (icao: string): Diagram => ({ v: 1, icao, src: "osm", baked_at: "2026-12-10", bbox: [-1500, -200, 1500, 200], rwy: [{ ref: "10/28", ends: ["10", "28"], a: [-1500, 0, 1500, 0], w: 60, l: 3000, s: "asphalt" }], twy: [], apr: [], heli: [], n: { twy: 3, gate: 1, stand: 2 } });

describe("schematic fallback", () => {
  it("draws the catalogue runway to scale, west–east, with a surface hint", () => {
    const d = schematicDiagram({ icao: "EPXX", size: 2, longest_runway_ft: 3000, runway_surface: "grass" });
    expect(d.src).toBe("schematic"); expect(isDiagram(d)).toBe(true);
    expect(d.rwy[0]).toMatchObject({ l: 914, w: 18, s: "grass", a: [-457, 0, 457, 0] });
    expect(runwayTitle(d.rwy[0]!)).toBe("RWY");
  });
  it("copes with missing catalogue data and water aerodromes", () => {
    expect(schematicDiagram({ icao: "ZZZZ" }).rwy[0]!.l).toBeGreaterThan(1000);
    expect(schematicDiagram({ icao: "ZZZZ", has_water: true, size: 1 }).rwy[0]!.s).toBe("water");
  });
});

describe("localStorage cache", () => {
  const T0 = 1_800_000_000_000;
  it("round-trips, honours the 90-day TTL and removes corrupt entries", () => {
    const s = mem();
    writeCachedDiagram("enva", osm("ENVA"), T0, s);
    expect(readCachedDiagram("ENVA", T0 + 1000, s)?.icao).toBe("ENVA");
    expect(readCachedDiagram("ENVA", T0 + DIAGRAM_TTL.osm - 1, s)).not.toBeNull();
    expect(readCachedDiagram("ENVA", T0 + DIAGRAM_TTL.osm + 1, s)).toBeNull();
    expect(s.data.has("ss:apd:v1:ENVA")).toBe(false);
    s.setItem("ss:apd:v1:BAD", "{not json"); expect(readCachedDiagram("BAD", T0, s)).toBeNull(); expect(s.data.has("ss:apd:v1:BAD")).toBe(false);
    s.setItem("ss:apd:v1:ODD", JSON.stringify({ exp: T0 + 5, d: { v: 2 } })); expect(readCachedDiagram("ODD", T0, s)).toBeNull();
  });
  it("keeps at most 40 airports, evicting the oldest, and never stores the schematic", () => {
    const s = mem();
    for (let i = 0; i < 45; i++) writeCachedDiagram(`A${String(i).padStart(3, "0")}`, osm(`A${i}`), T0 + i, s);
    expect(JSON.parse(s.data.get("ss:apd:v1:idx")!)).toHaveLength(40);
    expect(readCachedDiagram("A000", T0 + 100, s)).toBeNull();
    expect(readCachedDiagram("A044", T0 + 100, s)).not.toBeNull();
    writeCachedDiagram("EPXX", schematicDiagram({ icao: "EPXX" }), T0, s);
    expect(s.data.has("ss:apd:v1:EPXX")).toBe(false);
  });
  it("survives a full quota and a missing storage", () => {
    const full = mem(); let n = 0; const setItem = full.setItem; full.setItem = (k, v) => { if (k.endsWith(":idx") || n++ < 3) setItem(k, v); else if (n++ > 5) setItem(k, v); else throw new Error("QuotaExceededError"); };
    expect(() => { for (let i = 0; i < 6; i++) writeCachedDiagram(`B${i}`, osm(`B${i}`), T0, full); }).not.toThrow();
    expect(readCachedDiagram("ENVA", T0, null)).toBeNull();
    expect(() => writeCachedDiagram("ENVA", osm("ENVA"), T0, null)).not.toThrow();
  });
});

describe("view helpers", () => {
  it("frames the bbox in a square window with a floor", () => {
    expect(diagramView(osm("X"))).toMatchObject({ cx: 0, cy: 0 }); expect(diagramView(osm("X")).half).toBeCloseTo(1500 * 1.14 + 120, 5);
    expect(diagramView(schematicDiagram({ icao: "S", longest_runway_ft: 600 })).half).toBe(700);
  });
  it("picks a readable scale bar", () => {
    expect(niceScale(4000)).toEqual({ meters: 1000, label: "1 KM" });
    expect(niceScale(1500)).toEqual({ meters: 250, label: "250 M" });
    expect(niceScale(30)).toEqual({ meters: 100, label: "100 M" });
  });
});
