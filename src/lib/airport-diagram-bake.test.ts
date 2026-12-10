import { describe, expect, it, vi } from "vitest";
import { bakeDiagram, type AnchorRow } from "./airport-diagram-bake";
import type { OverpassElement } from "./airport-diagram-geo";

const anchor = (o: Partial<AnchorRow> = {}): AnchorRow => ({ icao: "ENVA", lat: 63.457, lon: 10.924, size: 5, longest_runway_ft: 9000, eligible: true, ...o });
const rwy: OverpassElement = { type: "way", tags: { aeroway: "runway", ref: "09/27" }, geometry: [{ lat: 63.457, lon: 10.9 }, { lat: 63.457, lon: 10.95 }] };
const now = () => new Date("2026-12-10T10:00:00Z");

describe("bakeDiagram", () => {
  it("never calls Overpass for airports without an active FBO", async () => {
    const overpass = vi.fn();
    const r = await bakeDiagram({ anchor: async () => anchor({ eligible: false }), overpass, now }, "enva");
    expect(overpass).not.toHaveBeenCalled();
    expect(r).toMatchObject({ status: 200, persist: false, cacheSeconds: 3600, body: { src: "none", icao: "ENVA" } });
  });
  it("rejects garbage codes and unknown airports without touching the network", async () => {
    const overpass = vi.fn(), a = vi.fn(async () => null);
    expect((await bakeDiagram({ anchor: a, overpass, now }, "../etc")).status).toBe(404);
    expect(a).not.toHaveBeenCalled();
    expect((await bakeDiagram({ anchor: a, overpass, now }, "ZZZZ")).status).toBe(404);
    expect(overpass).not.toHaveBeenCalled();
  });
  it("bakes and persists a diagram with one bounding-box query when it finds runways", async () => {
    const overpass = vi.fn(async (_q: string) => [rwy]);
    const r = await bakeDiagram({ anchor: async () => anchor(), overpass, now }, "ENVA");
    expect(overpass).toHaveBeenCalledTimes(1);
    expect(overpass.mock.calls[0]![0]).toContain("[bbox:");
    expect(r).toMatchObject({ status: 200, persist: true, body: { src: "osm", baked_at: "2026-12-10" } });
  });
  it("retries once with a box twice as wide when the first one holds no runway", async () => {
    const overpass = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([rwy]);
    const r = await bakeDiagram({ anchor: async () => anchor(), overpass, now }, "ENVA");
    expect(overpass).toHaveBeenCalledTimes(2);
    const span = (q: string) => { const m = /\[bbox:([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+)\]/.exec(q)!; return Number(m[3]) - Number(m[1]); };
    expect(span(overpass.mock.calls[1]![0])).toBeGreaterThan(span(overpass.mock.calls[0]![0]) * 1.9);
    expect(r.body).toMatchObject({ src: "osm" });
  });
  it("stores a negative result when OSM has nothing, but never stores failures", async () => {
    const empty = await bakeDiagram({ anchor: async () => anchor(), overpass: async () => [], now }, "ENVA");
    expect(empty).toMatchObject({ status: 200, persist: true, body: { src: "empty" } });
    const failed = await bakeDiagram({ anchor: async () => anchor(), overpass: async () => { throw new Error("429"); }, now }, "ENVA");
    expect(failed).toMatchObject({ status: 502, persist: false, cacheSeconds: 120, body: { detail: "429" } });
    const down = await bakeDiagram({ anchor: async () => { throw new Error("db"); }, overpass: vi.fn(), now }, "ENVA");
    expect(down).toMatchObject({ status: 502, persist: false });
  });
  it("hands the browser an anchor when Overpass fails (only for FBO airports) and can skip the server attempt", async () => {
    const failed = await bakeDiagram({ anchor: async () => anchor(), overpass: async () => { throw new Error("overpass-api.de: HTTP 403"); }, now }, "ENVA");
    expect(failed).toMatchObject({ status: 502, persist: false, cacheSeconds: 120, body: { detail: expect.stringContaining("403"), anchor: { lat: 63.457, lon: 10.924, radius_m: 3146, longest_runway_ft: 9000 } } });
    const overpass = vi.fn();
    const paused = await bakeDiagram({ anchor: async () => anchor(), overpass, now, skipOverpass: true }, "ENVA");
    expect(overpass).not.toHaveBeenCalled();
    expect(paused).toMatchObject({ status: 502, body: { anchor: { radius_m: 3146 } } });
    const none = await bakeDiagram({ anchor: async () => anchor({ eligible: false }), overpass, now, skipOverpass: true }, "ENVA");
    expect(none).toMatchObject({ status: 200, body: { src: "none" } }); // no anchor leaks for airports without an FBO
  });
});
