// CR-44 — client side of the Airport Diagram: schematic fallback, localStorage LRU cache (90 days) and the TanStack query.
// No polling: the diagram is immutable once baked (staleTime Infinity) and read from localStorage before any network call.
import { queryOptions } from "@tanstack/react-query";
import { parseOverpassReply } from "./overpass-reply";
import { mirrorsFor, queryMirrors } from "./overpass-mirrors";
import { FT_TO_M, normalizeOverpass, overpassBboxQuery, type Diagram, type OverpassElement } from "./airport-diagram-geo";
export type { Diagram, DiagramRunway, DiagramTaxiway } from "./airport-diagram-geo";

export type DiagramAirport = {
  icao: string; name?: string | null; size?: number | null; elevation_ft?: number | null;
  longest_runway_ft?: number | null; longest_paved_ft?: number | null; longest_unpaved_ft?: number | null;
  runway_surface?: string | null; has_water?: boolean | null;
};

const DAY = 86_400_000;
export const DIAGRAM_TTL = { osm: 90 * DAY, empty: 7 * DAY, none: 3_600_000 } as const;
const PREFIX = "ss:apd:v1:", INDEX_KEY = `${PREFIX}idx`, MAX_ENTRIES = 40;
export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const browserStorage = (): StorageLike | null => { try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; } };

export function isDiagram(x: unknown): x is Diagram {
  const d = x as Diagram | null;
  return Boolean(d && typeof d === "object" && d.v === 1 && typeof d.icao === "string" && Array.isArray(d.rwy) && Array.isArray(d.twy) && Array.isArray(d.apr) && Array.isArray(d.heli)
    && Array.isArray(d.bbox) && d.bbox.length === 4 && d.n && typeof d.n.twy === "number" && (d.src === "osm" || d.src === "empty" || d.src === "none" || d.src === "schematic"));
}
const readIndex = (s: StorageLike): string[] => { try { const v = JSON.parse(s.getItem(INDEX_KEY) ?? "[]"); return Array.isArray(v) ? v.filter((k): k is string => typeof k === "string") : []; } catch { return []; } };

/** Reads a cached diagram; expired or corrupt entries are removed. */
export function readCachedDiagram(icao: string, now = Date.now(), storage: StorageLike | null = browserStorage()): Diagram | null {
  if (!storage) return null;
  const key = PREFIX + icao.toUpperCase();
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const v = JSON.parse(raw) as { exp?: number; d?: unknown };
    if (typeof v.exp !== "number" || v.exp <= now || !isDiagram(v.d)) { storage.removeItem(key); return null; }
    return v.d;
  } catch { try { storage.removeItem(key); } catch { /* ignore */ } return null; }
}
/** Stores a diagram and keeps at most 40 airports (least recently written evicted first). */
export function writeCachedDiagram(icao: string, d: Diagram, now = Date.now(), storage: StorageLike | null = browserStorage()): void {
  if (!storage || d.src === "schematic") return;
  const code = icao.toUpperCase(), key = PREFIX + code, value = JSON.stringify({ exp: now + DIAGRAM_TTL[d.src], d });
  const idx = readIndex(storage).filter(k => k !== code);
  while (idx.length >= MAX_ENTRIES) { const old = idx.shift()!; try { storage.removeItem(PREFIX + old); } catch { /* ignore */ } }
  try { storage.setItem(key, value); }
  catch { // quota: drop the oldest half once and retry
    for (const old of idx.splice(0, Math.ceil(idx.length / 2))) { try { storage.removeItem(PREFIX + old); } catch { /* ignore */ } }
    try { storage.setItem(key, value); } catch { return; }
  }
  idx.push(code);
  try { storage.setItem(INDEX_KEY, JSON.stringify(idx)); } catch { /* index is best effort */ }
}

/** Schematic runway from the airports catalogue (no OSM data / small airfield / error). Orientation is unknown, so it is drawn west–east. */
export function schematicDiagram(a: DiagramAirport): Diagram {
  const size = a.size ?? 3, ft = a.longest_runway_ft ?? a.longest_paved_ft ?? a.longest_unpaved_ft ?? (size <= 1 ? 2000 : size === 2 ? 3000 : size === 3 ? 5000 : 8000);
  const l = Math.max(150, Math.round(ft * FT_TO_M)), w = size <= 2 ? 18 : size === 3 ? 30 : 45, half = Math.round(l / 2);
  const surface = a.has_water ? "water" : a.runway_surface ?? (a.longest_paved_ft ? "asphalt" : null);
  return { v: 1, icao: a.icao, src: "schematic", bbox: [-half, -Math.round(l * 0.12), half, Math.round(l * 0.12)], rwy: [{ ref: null, ends: [null, null], a: [-half, 0, half, 0], w, l, s: surface }], twy: [], apr: [], heli: [], n: { twy: 0, gate: 0, stand: 0 } };
}

/** Square view window in metres: centre + half-size, with padding and a floor so a tiny strip is not blown up. */
export function diagramView(d: Diagram): { cx: number; cy: number; half: number } {
  const [x0, y0, x1, y1] = d.bbox;
  return { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, half: Math.max(700, (Math.max(x1 - x0, y1 - y0) / 2) * 1.14 + 120) };
}
export function niceScale(viewWidthM: number): { meters: number; label: string } {
  const steps = [100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000], target = viewWidthM * 0.3;
  const meters = [...steps].reverse().find(s => s <= target) ?? 100;
  return { meters, label: meters >= 1000 ? `${meters / 1000} KM` : `${meters} M` };
}
export const runwayTitle = (r: Diagram["rwy"][number]) => {
  if (!(r.ends[0] && r.ends[1])) return r.ref ?? "RWY";
  const [a, b] = r.ends, n = (e: string) => Number(e.slice(0, 2));
  return n(a) <= n(b) ? `${a}-${b}` : `${b}-${a}`; // lower designator first, whichever end the OSM way starts at
};

/** The Worker could not bake (Overpass blocks Cloudflare IPs) and hands the browser what it needs to do it once. */
export type ClientBakeAnchor = { lat: number; lon: number; radius_m: number; size?: number | null; longest_runway_ft?: number | null };
export class ClientBakeNeeded extends Error {
  constructor(readonly anchor: ClientBakeAnchor, readonly detail?: string) { super("Airport diagram must be baked by the browser"); }
}
const isAnchor = (a: unknown): a is ClientBakeAnchor => { const x = a as ClientBakeAnchor | null; return Boolean(x && typeof x === "object" && Number.isFinite(x.lat) && Number.isFinite(x.lon) && Number.isFinite(x.radius_m) && Math.abs(x.lat) <= 90 && Math.abs(x.lon) <= 180); };

/** `retry` = the player pressed "Retry": the Worker skips its cached failure and its pause (rate limited on the server). */
export async function fetchDiagram(icao: string, fetchImpl: typeof fetch = fetch, opts: { retry?: boolean } = {}): Promise<Diagram> {
  const res = await fetchImpl(`/api/public/airport-diagram/${encodeURIComponent(icao.toUpperCase())}${opts.retry ? "?retry=1" : ""}`, { headers: { accept: "application/json" } });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { anchor?: unknown; detail?: string } | null;
    if (res.status === 502 && body && isAnchor(body.anchor)) throw new ClientBakeNeeded(body.anchor, body.detail);
    throw new Error(`Airport diagram unavailable (${res.status})`);
  }
  const d: unknown = await res.json();
  if (!isDiagram(d)) throw new Error("Airport diagram has an unexpected shape");
  return d;
}

/** Asks the same mirrors as the Worker (continent extract first, then global instances); every one gets its own 15 s timeout signal.
 *  Requests come from the player's own IP, not from Cloudflare. A mirror that is down, blocks CORS or times out simply hands over to the next one. */
async function overpassFromBrowser(query: string, anchor: ClientBakeAnchor, fetchImpl: typeof fetch): Promise<OverpassElement[]> {
  return queryMirrors(mirrorsFor(anchor.lat, anchor.lon), async (url) => {
    const res = await fetchImpl(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: `data=${encodeURIComponent(query)}`, signal: AbortSignal.timeout(15_000) });
    return parseOverpassReply(res.status, await res.text());
  });
}
/** Runs the Overpass query in the browser and converts it with the same normalizer the Worker uses. Null when OSM has no runway here. */
export async function bakeInBrowser(icao: string, anchor: ClientBakeAnchor, fetchImpl: typeof fetch = fetch): Promise<Diagram | null> {
  const base = { icao: icao.toUpperCase(), lat: anchor.lat, lon: anchor.lon, size: anchor.size ?? null, longest_runway_ft: anchor.longest_runway_ft ?? null };
  let d = normalizeOverpass(await overpassFromBrowser(overpassBboxQuery(anchor.lat, anchor.lon, anchor.radius_m), anchor, fetchImpl), base);
  if (d.rwy.length === 0) d = normalizeOverpass(await overpassFromBrowser(overpassBboxQuery(anchor.lat, anchor.lon, anchor.radius_m * 2), anchor, fetchImpl), base);
  return d.rwy.length > 0 ? d : null;
}
/** Hands the baked diagram to the Worker (stored once in R2 for every later player). Resolves to the diagram the server holds, or null when it did not accept. */
export async function uploadDiagram(icao: string, diagram: Diagram, token: string, fetchImpl: typeof fetch = fetch): Promise<Diagram | null> {
  const res = await fetchImpl(`/api/public/airport-diagram/${encodeURIComponent(icao.toUpperCase())}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(diagram) });
  if (!res.ok) return null;
  const body = (await res.json().catch(() => null)) as { diagram?: unknown } | null;
  return body && isDiagram(body.diagram) ? body.diagram : null;
}

const CB_LOCK = `${PREFIX}cb:`, CB_BACKOFF = 3 * 60_000;
const baking = new Map<string, Promise<Diagram>>();
/** One bake per airport per tab, and at most one attempt per 3 minutes after a failure (no hammering of Overpass); `force` (the Retry button) ignores that pause. */
export function clientAssistedBake(icao: string, anchor: ClientBakeAnchor, opts: { fetchImpl?: typeof fetch; getToken?: () => Promise<string | null>; storage?: StorageLike | null; now?: number; force?: boolean } = {}): Promise<Diagram> {
  const code = icao.toUpperCase(), storage = opts.storage === undefined ? browserStorage() : opts.storage, now = opts.now ?? Date.now(), fetchImpl = opts.fetchImpl ?? fetch;
  const running = baking.get(code);
  if (running) return running;
  const last = Number(storage?.getItem(CB_LOCK + code) ?? 0);
  if (!opts.force && last && now - last < CB_BACKOFF) return Promise.reject(new Error("Airport diagram bake paused after a recent failure"));
  const job = (async () => {
    try {
      const diagram = await bakeInBrowser(code, anchor, fetchImpl);
      if (!diagram) throw new Error("No runway data in OpenStreetMap for this airport");
      const token = await (opts.getToken ?? defaultToken)().catch(() => null);
      const stored = token ? await uploadDiagram(code, diagram, token, fetchImpl).catch(() => null) : null;
      return stored ?? diagram; // even if the upload is refused the player keeps the diagram he just baked
    } catch (e) { try { storage?.setItem(CB_LOCK + code, String(now)); } catch { /* ignore */ } throw e; }
  })().finally(() => baking.delete(code));
  baking.set(code, job);
  return job;
}
async function defaultToken(): Promise<string | null> {
  const { supabase } = await import("@/integrations/supabase/client");
  return (await supabase.auth.getSession()).data.session?.access_token ?? null;
}

/** Icaos for which the player pressed "Retry": the next query run asks the Worker with ?retry=1 and ignores the browser's own pause. */
const forceRetry = new Set<string>();
export const requestDiagramRetry = (icao: string): void => { forceRetry.add(icao.toUpperCase()); };
/** Short, player-facing reason (the long per-mirror detail stays in the error for the console / tooltip). */
export const diagramFailureText = (e: unknown): string => {
  const m = e instanceof Error ? e.message : "";
  if (/paused after a recent failure/i.test(m)) return "The last attempt failed a moment ago — press Retry.";
  if (/No runway data in OpenStreetMap/i.test(m)) return "OpenStreetMap has no runway data for this airfield.";
  return "OpenStreetMap servers are not answering right now.";
};

export const airportDiagramQuery = (icao: string) => queryOptions({
  queryKey: ["airport-diagram", icao.toUpperCase(), 1],
  staleTime: Infinity, gcTime: DAY, retry: false, refetchInterval: false, refetchOnWindowFocus: false, refetchOnReconnect: false,
  queryFn: async () => {
    const cached = readCachedDiagram(icao);
    if (cached) return cached;
    const retry = forceRetry.delete(icao.toUpperCase());
    let d: Diagram;
    try { d = await fetchDiagram(icao, fetch, { retry }); }
    catch (e) { if (!(e instanceof ClientBakeNeeded)) throw e; d = await clientAssistedBake(icao, e.anchor, { force: retry }); }
    writeCachedDiagram(icao, d);
    return d;
  },
});
