import { describe, expect, it } from "vitest";
import { vi } from "vitest";
import { ClientBakeNeeded, DIAGRAM_TTL, bakeInBrowser, clientAssistedBake, diagramFailureText, diagramView, fetchDiagram, isDiagram, niceScale, readCachedDiagram, runwayTitle, schematicDiagram, uploadDiagram, writeCachedDiagram, type StorageLike } from "./airport-diagram";
import { mirrorsFor } from "./overpass-mirrors";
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

describe("runwayTitle", () => {
  const r = (ends: [string | null, string | null], ref: string | null = null) => ({ ref, ends, a: [0, 0, 1, 1] as [number, number, number, number], w: 45, l: 2000, s: null });
  it("always lists the lower designator first, whichever end the way starts at", () => {
    expect(runwayTitle(r(["27", "09"]))).toBe("09-27"); expect(runwayTitle(r(["09", "27"]))).toBe("09-27");
    expect(runwayTitle(r(["36L", "18R"]))).toBe("18R-36L"); expect(runwayTitle(r([null, null], "05/23"))).toBe("05/23"); expect(runwayTitle(r([null, null]))).toBe("RWY");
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

describe("client-assisted bake", () => {
  const anchor = { lat: 63.457, lon: 10.924, radius_m: 5200, size: 5, longest_runway_ft: 9022 };
  const k = Math.cos((63.457 * Math.PI) / 180) * 111_320;
  const elements = [{ type: "way", tags: { aeroway: "runway", ref: "09/27" }, geometry: [{ lat: 63.457, lon: 10.924 - 1375 / k }, { lat: 63.457, lon: 10.924 + 1375 / k }] }];
  const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const MIRRORS = mirrorsFor(anchor.lat, anchor.lon).map(m => m.url); // Norway: Europe extract first, then the three global instances

  it("fetchDiagram turns a 502 with an anchor into ClientBakeNeeded, other failures stay plain errors", async () => {
    const f = vi.fn(async () => ok({ error: "x", detail: "403", anchor }, 502)) as unknown as typeof fetch;
    await expect(fetchDiagram("ENVA", f)).rejects.toBeInstanceOf(ClientBakeNeeded);
    await expect(fetchDiagram("ENVA", (async () => ok({ error: "x" }, 502)) as typeof fetch)).rejects.toThrow("unavailable (502)");
    await expect(fetchDiagram("ENVA", (async () => ok({ error: "x", anchor: { lat: 999, lon: 0, radius_m: 1 } }, 502)) as typeof fetch)).rejects.toThrow("unavailable");
    expect(await fetchDiagram("ENVA", (async () => ok(osm("ENVA"))) as typeof fetch)).toMatchObject({ icao: "ENVA" });
  });
  it("bakes with the shared normalizer, trying the next instance when one fails", async () => {
    const urls: string[] = [];
    const f = (async (url: string, init: RequestInit) => { urls.push(url); expect(decodeURIComponent(String(init.body))).toContain("[timeout:12][bbox:"); return urls.length === 1 ? ok({}, 429) : ok({ elements }); }) as unknown as typeof fetch;
    const d = await bakeInBrowser("enva", anchor, f);
    expect(urls).toEqual(MIRRORS.slice(0, 2)); // stops at the first instance that answers
    expect(d).toMatchObject({ icao: "ENVA", src: "osm", rwy: [{ ends: ["09", "27"], l: 2750 }] });
  });
  it("retries with a wider box, and returns null when OSM has no runway at all", async () => {
    const queries: string[] = [];
    const f = (async (_u: string, init: RequestInit) => { const q = decodeURIComponent(String(init.body)); queries.push(q); return ok({ elements: q === queries[0] ? [] : elements }); }) as unknown as typeof fetch;
    expect(await bakeInBrowser("ENVA", anchor, f)).not.toBeNull();
    const distinct = [...new Set(queries)];
    expect(distinct).toHaveLength(2); expect(distinct[1]).toContain("[bbox:");
    expect(await bakeInBrowser("ENVA", anchor, (async () => ok({ elements: [] })) as typeof fetch)).toBeNull(); // global instances agree: nothing mapped
    await expect(bakeInBrowser("ENVA", anchor, (async () => ok({}, 403)) as typeof fetch)).rejects.toThrow("HTTP 403");
  });
  it("an empty answer from a continent extract is never taken for 'OSM has nothing here'", async () => {
    const f = (async (url: string) => (url.includes("dresel") ? ok({ elements: [] }) : ok({}, 504))) as unknown as typeof fetch;
    await expect(bakeInBrowser("ENVA", anchor, f)).rejects.toThrow(/nothing in this continent extract.*HTTP 504/);
    const g = (async (url: string) => (url.includes("dresel") ? ok({ elements: [] }) : ok({ elements }))) as unknown as typeof fetch;
    expect(await bakeInBrowser("ENVA", anchor, g)).toMatchObject({ src: "osm" }); // the next mirror decides
  });
  it("a 504, a network error or a timeout on one instance never stops the fallback chain", async () => {
    const seen: string[] = [];
    const f = (async (url: string) => { seen.push(url); if (seen.length === 1) return ok({}, 504); if (seen.length === 2) throw new DOMException("timed out", "TimeoutError"); return ok({ elements }); }) as unknown as typeof fetch;
    expect(await bakeInBrowser("ENVA", anchor, f)).toMatchObject({ src: "osm" });
    expect(seen).toEqual(MIRRORS.slice(0, 3));
    const signals: AbortSignal[] = [];
    const g = (async (_u: string, init: RequestInit) => { signals.push(init.signal as AbortSignal); return ok({}, 504); }) as unknown as typeof fetch;
    await expect(bakeInBrowser("ENVA", anchor, g)).rejects.toThrow(/HTTP 504.*HTTP 504.*HTTP 504.*HTTP 504/);
    expect(new Set(signals).size).toBe(MIRRORS.length); // independent timeout per instance, none shared
  });
  it("uploads with the user's token and accepts only a valid diagram back", async () => {
    const f = vi.fn(async (_u: string, init: RequestInit) => { expect((init.headers as Record<string, string>)["authorization"]).toBe("Bearer tok"); return ok({ ok: true, diagram: osm("ENVA") }, 201); }) as unknown as typeof fetch;
    expect(await uploadDiagram("ENVA", osm("ENVA"), "tok", f)).toMatchObject({ icao: "ENVA" });
    expect(await uploadDiagram("ENVA", osm("ENVA"), "tok", (async () => ok({ error: "no" }, 403)) as typeof fetch)).toBeNull();
    expect(await uploadDiagram("ENVA", osm("ENVA"), "tok", (async () => ok({ diagram: { v: 3 } })) as typeof fetch)).toBeNull();
  });
  it("one bake per airport at a time, uploads the result, and keeps the local diagram when the upload is refused", async () => {
    const calls: string[] = [];
    const f = (async (url: string, init?: RequestInit) => { calls.push(`${init?.method ?? "GET"} ${url}`); return url.includes("overpass") ? ok({ elements }) : ok({ error: "nope" }, 503); }) as unknown as typeof fetch;
    const storage = mem(), getToken = async () => "tok";
    const [a, b] = await Promise.all([clientAssistedBake("ENVA", anchor, { fetchImpl: f, getToken, storage }), clientAssistedBake("ENVA", anchor, { fetchImpl: f, getToken, storage })]);
    expect(a).toBe(b); expect(a.src).toBe("osm");
    expect(calls.filter(c => c.includes("overpass"))).toHaveLength(1);
    expect(calls.filter(c => c.startsWith("POST /api/"))).toHaveLength(1);
  });
  it("does not upload when signed out, pauses 3 minutes after a failed bake, and Retry (force) ignores the pause", async () => {
    const calls: string[] = [], storage = mem();
    const ok1 = (async (url: string) => { calls.push(url); return ok({ elements }); }) as unknown as typeof fetch;
    await clientAssistedBake("ENGM", anchor, { fetchImpl: ok1, getToken: async () => null, storage });
    expect(calls.some(c => c.startsWith("/api/"))).toBe(false);
    const boom = (async () => ok({}, 403)) as typeof fetch, T = 1_800_000_000_000;
    await expect(clientAssistedBake("ENBR", anchor, { fetchImpl: boom, getToken: async () => "t", storage, now: T })).rejects.toThrow();
    const again = vi.fn();
    await expect(clientAssistedBake("ENBR", anchor, { fetchImpl: again as unknown as typeof fetch, storage, now: T + 60_000 })).rejects.toThrow("paused");
    expect(again).not.toHaveBeenCalled();
    await expect(clientAssistedBake("ENBR", anchor, { fetchImpl: ok1, getToken: async () => null, storage, now: T + 60_000, force: true })).resolves.toMatchObject({ src: "osm" });
    await expect(clientAssistedBake("ENBR", anchor, { fetchImpl: ok1, getToken: async () => null, storage, now: T + 4 * 60_000 })).resolves.toMatchObject({ src: "osm" });
  });
});

describe("Retry and failure text", () => {
  it("fetchDiagram asks the Worker to skip its cached failure only on Retry", async () => {
    const urls: string[] = [];
    const f = (async (u: string) => { urls.push(u); return new Response(JSON.stringify(osm("ENVA"))); }) as unknown as typeof fetch;
    await fetchDiagram("enva", f); await fetchDiagram("enva", f, { retry: true });
    expect(urls).toEqual(["/api/public/airport-diagram/ENVA", "/api/public/airport-diagram/ENVA?retry=1"]);
  });
  it("turns technical errors into one readable sentence", () => {
    expect(diagramFailureText(new Error("overpass.private.coffee: HTTP 200 but not JSON | maps.vk.com: HTTP 504"))).toMatch(/not answering/);
    expect(diagramFailureText(new Error("Airport diagram bake paused after a recent failure"))).toMatch(/press Retry/);
    expect(diagramFailureText(new Error("No runway data in OpenStreetMap for this airport"))).toMatch(/no runway data/);
  });
});
