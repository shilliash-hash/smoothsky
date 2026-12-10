// CR-44 — "bake once, serve forever" core: anchor RPC → Overpass → compact diagram. No Cloudflare/DOM types, so it is unit-testable.
import { aroundRadiusM, normalizeOverpass, overpassAreaQuery, overpassAroundQuery, type Diagram, type DiagramAnchor, type OverpassElement } from "./airport-diagram-geo";

export type AnchorRow = DiagramAnchor & { name?: string | null; elevation_ft?: number | null; runway_surface?: string | null; has_water?: boolean | null; eligible: boolean };
export type BakeDeps = {
  anchor: (icao: string) => Promise<AnchorRow | null>;
  /** Must throw on any transport / quota / timeout problem (the caller then answers 502 and does NOT store anything). */
  overpass: (query: string) => Promise<OverpassElement[]>;
  now?: () => Date;
};
export type BakeResult = { status: 200 | 404 | 502; body: Diagram | { error: string }; /** seconds the response may be cached */ cacheSeconds: number; /** store durably (R2) */ persist: boolean };

export const ICAO_RE = /^[A-Z0-9]{2,6}$/;
const DAY = 86_400;
const stub = (icao: string, src: Diagram["src"], bakedAt: string): Diagram => ({ v: 1, icao, src, baked_at: bakedAt, bbox: [-500, -500, 500, 500], rwy: [], twy: [], apr: [], heli: [], n: { twy: 0, gate: 0, stand: 0 } });

export async function bakeDiagram(deps: BakeDeps, rawIcao: string): Promise<BakeResult> {
  const icao = rawIcao.trim().toUpperCase(), today = (deps.now?.() ?? new Date()).toISOString().slice(0, 10);
  if (!ICAO_RE.test(icao)) return { status: 404, body: { error: "unknown airport" }, cacheSeconds: DAY, persist: false };
  let anchor: AnchorRow | null;
  try { anchor = await deps.anchor(icao); } catch { return { status: 502, body: { error: "catalogue unavailable" }, cacheSeconds: 60, persist: false }; }
  if (!anchor) return { status: 404, body: { error: "unknown airport" }, cacheSeconds: DAY, persist: false };
  // Only airports that host an active FBO are baked: the set of Overpass requests is bounded by the number of FBO airports in the game.
  if (!anchor.eligible) return { status: 200, body: stub(icao, "none", today), cacheSeconds: 3600, persist: false };
  try {
    let d = normalizeOverpass(await deps.overpass(overpassAreaQuery(icao)), anchor, today);
    if (d.rwy.length === 0) { // aerodrome mapped only as a point/with other tags: fall back to a radius around the catalogue position
      const around = normalizeOverpass(await deps.overpass(overpassAroundQuery(anchor.lat, anchor.lon, aroundRadiusM(anchor.longest_runway_ft))), anchor, today);
      if (around.rwy.length > 0 || d.src === "empty") d = around;
    }
    return { status: 200, body: d, cacheSeconds: d.src === "osm" ? 90 * DAY : 30 * DAY, persist: true };
  } catch { return { status: 502, body: { error: "OpenStreetMap data temporarily unavailable" }, cacheSeconds: 900, persist: false }; }
}
