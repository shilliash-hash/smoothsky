// CR-44 — client side of the Airport Diagram: schematic fallback, localStorage LRU cache (90 days) and the TanStack query.
// No polling: the diagram is immutable once baked (staleTime Infinity) and read from localStorage before any network call.
import { queryOptions } from "@tanstack/react-query";
import { FT_TO_M, type Diagram } from "./airport-diagram-geo";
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
export const runwayTitle = (r: Diagram["rwy"][number]) => r.ends[0] && r.ends[1] ? `${r.ends[0]}-${r.ends[1]}` : r.ref ?? "RWY";

export async function fetchDiagram(icao: string, fetchImpl: typeof fetch = fetch): Promise<Diagram> {
  const res = await fetchImpl(`/api/public/airport-diagram/${encodeURIComponent(icao.toUpperCase())}`, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`Airport diagram unavailable (${res.status})`);
  const d: unknown = await res.json();
  if (!isDiagram(d)) throw new Error("Airport diagram has an unexpected shape");
  return d;
}
export const airportDiagramQuery = (icao: string) => queryOptions({
  queryKey: ["airport-diagram", icao.toUpperCase(), 1],
  staleTime: Infinity, gcTime: DAY, retry: 1, refetchInterval: false, refetchOnWindowFocus: false, refetchOnReconnect: false,
  queryFn: async () => { const cached = readCachedDiagram(icao); if (cached) return cached; const d = await fetchDiagram(icao); writeCachedDiagram(icao, d); return d; },
});
