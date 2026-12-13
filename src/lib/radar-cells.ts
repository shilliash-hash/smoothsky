// CR-57 — radar map cells (docs/sql/0142). The map asks only for the fixed grid cells in view; each cell is cached
// for 15 min and never polled, so panning back and forth reuses the cache and an idle radar sends nothing.
import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { AirportCategory } from "./radar-filters";

export type RadarCellAirport = {
  icao: string;
  name: string;
  lat: number;
  lon: number;
  size: number;
  /** bit 1 = military, bit 2 = grass strip */
  cat: number;
  pax_pct: number | null;
  ops_7d: number;
  parked: number;
  fbo_n: number;
  /** CR-65 (0155): earned development level (1 = start), bar % and an active Airport Special Op; absent before 0155. */
  dev_level?: number;
  dev_pct?: number;
  ops?: boolean;
};
export type RadarBand = 0 | 1 | 2;
export type RadarCell = { band: RadarBand; x: number; y: number };
export type RadarBounds = { south: number; west: number; north: number; east: number };

export const RADAR_CELL_STEP: Record<RadarBand, number> = { 0: 360, 1: 15, 2: 5 };
/** More cells than this in view means the zoom is too far out for the band: the coarser band is used instead. */
export const RADAR_MAX_CELLS = 30;
export const RADAR_MAX_LABELS = 40;

export const radarBand = (zoom: number): RadarBand => (zoom <= 4 ? 0 : zoom <= 6 ? 1 : 2);

/** Fixed grid cells covering the bounds (date line safe); band 0 is a single world cell. */
export function radarCells(band: RadarBand, b: RadarBounds): RadarCell[] {
  if (band === 0) return [{ band: 0, x: 0, y: 0 }];
  const step = RADAR_CELL_STEP[band];
  const cols = 360 / step,
    rows = 180 / step;
  const y0 = Math.max(0, Math.floor((Math.max(-90, b.south) + 90) / step));
  const y1 = Math.min(rows - 1, Math.floor((Math.min(89.999, b.north) + 90) / step));
  const xs = new Set<number>();
  if (b.east - b.west >= 360) for (let x = 0; x < cols; x++) xs.add(x);
  else {
    const first = Math.floor((b.west + 180) / step),
      last = Math.floor((b.east + 180) / step);
    for (let x = first; x <= last; x++) xs.add(((x % cols) + cols) % cols);
  }
  const cells: RadarCell[] = [];
  for (let y = y0; y <= y1; y++)
    for (const x of [...xs].sort((p, q) => p - q)) cells.push({ band, x, y });
  if (cells.length > RADAR_MAX_CELLS) return band === 2 ? radarCells(1, b) : radarCells(0, b);
  return cells;
}

export const radarCellQuery = (cell: RadarCell, tiers: readonly number[]) => {
  const sorted = [...new Set(tiers)].sort((a, b) => a - b);
  return queryOptions({
    queryKey: ["radar-cell", cell.band, cell.x, cell.y, sorted],
    queryFn: async () => {
      const { data, error } = await supabase.rpc(
        "radar_map_cell" as never,
        {
          p_band: cell.band,
          p_x: cell.x,
          p_y: cell.y,
          p_tiers: sorted,
        } as never,
      );
      if (error) throw new Error(error.message);
      return (data ?? []) as unknown as RadarCellAirport[];
    },
    staleTime: 15 * 60_000,
    gcTime: 30 * 60_000,
    refetchInterval: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
};

/**
 * Each airport belongs to exactly one category (CR-57): military first, then grass strip, otherwise civilian.
 * (The old airportMatches() let a non-military grass strip through "Civilian", so switching "Grass strips" off did nothing.)
 */
export function radarCategoryMatch(cat: number, categories: readonly AirportCategory[]) {
  const kind: AirportCategory =
    (cat & 1) === 1 ? "Military" : (cat & 2) === 2 ? "Grass strips" : "Civilian";
  return categories.includes(kind);
}

/** Airports worth a tile: traffic, parked fleet, FBO, a developed airport (CR-65), or the player's own. */
export const radarImportance = (
  a: Pick<RadarCellAirport, "ops_7d" | "parked" | "fbo_n" | "dev_level">,
  mine = false,
) => (mine ? 10_000 : 0) + a.ops_7d + 5 * a.fbo_n + 3 * a.parked + 10 * Math.max(0, (a.dev_level ?? 1) - 1);

export type LabelCandidate = {
  key: string;
  x: number;
  y: number;
  w: number;
  h: number;
  priority: number;
};
export type PlacedLabel = LabelCandidate & { left: number; top: number };
/**
 * Greedy screen-space placement: highest priority first, four positions around the dot (up-right, up-left, down-right,
 * down-left); a label that fits nowhere is dropped. Dots themselves are reserved so labels never hide another airport's dot
 * that already has a label.
 */
export function placeLabels(
  candidates: LabelCandidate[],
  max = RADAR_MAX_LABELS,
  gap = 6,
): PlacedLabel[] {
  const placed: PlacedLabel[] = [];
  const hit = (l: number, t: number, w: number, h: number) =>
    placed.some(
      (p) => l < p.left + p.w + 2 && l + w + 2 > p.left && t < p.top + p.h + 2 && t + h + 2 > p.top,
    ) || placed.some((p) => p.x > l - 3 && p.x < l + w + 3 && p.y > t - 3 && p.y < t + h + 3);
  for (const c of [...candidates].sort(
    (a, b) => b.priority - a.priority || a.key.localeCompare(b.key),
  )) {
    if (placed.length >= max) break;
    const spots: [number, number][] = [
      [c.x + gap, c.y - gap - c.h],
      [c.x - gap - c.w, c.y - gap - c.h],
      [c.x + gap, c.y + gap],
      [c.x - gap - c.w, c.y + gap],
    ];
    const spot = spots.find(([l, t]) => !hit(l, t, c.w, c.h));
    if (spot) placed.push({ ...c, left: spot[0], top: spot[1] });
  }
  return placed;
}
