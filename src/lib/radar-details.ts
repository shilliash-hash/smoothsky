import { industryMatch, industryProfile, type FreightCategory, type ProfileAirport } from "./freight-matrix";

export type RadarBaseReference = { airport_icao: string; base_type: string };
export type RadarBaseSynergy = {
  icao: string;
  baseType: string;
  toBase: FreightCategory[];
  fromBase: FreightCategory[];
};

/** Pure, bidirectional comparison of profiles already computable from airports in memory. */
export function radarBaseSynergy(
  airport: ProfileAirport,
  bases: readonly RadarBaseReference[],
  airports: readonly ProfileAirport[],
): RadarBaseSynergy[] {
  const selected = industryProfile(airport);
  const byIcao = new Map(airports.map(item => [item.icao, item]));
  return bases.flatMap(base => {
    if (base.airport_icao === airport.icao) return [];
    const baseAirport = byIcao.get(base.airport_icao);
    if (!baseAirport) return [];
    const baseProfile = industryProfile(baseAirport);
    const toBase = industryMatch(selected, baseProfile);
    const fromBase = industryMatch(baseProfile, selected);
    if (toBase.length === 0 && fromBase.length === 0) return [];
    return [{ icao: base.airport_icao, baseType: base.base_type, toBase, fromBase }];
  }).sort((a, b) => Number(a.baseType !== "MAIN") - Number(b.baseType !== "MAIN") || a.icao.localeCompare(b.icao));
}

export function poolRatio(stock: number, capacity: number): number {
  if (!Number.isFinite(stock) || !Number.isFinite(capacity) || capacity <= 0) return 0;
  return Math.min(1, Math.max(0, stock / capacity));
}

export function radarRangeStatus(distance: number, range: number): "IN RANGE" | "EXCEEDS RANGE" | null {
  if (!Number.isFinite(distance) || !Number.isFinite(range) || range <= 0) return null;
  return distance <= range ? "IN RANGE" : "EXCEEDS RANGE";
}

const COMPASS_16 = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"] as const;

export function headingLabel(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  const degrees = ((Math.round(value) % 360) + 360) % 360;
  const direction = COMPASS_16[Math.round(degrees / 22.5) % 16] ?? "N";
  return `${degrees}° ${direction}`;
}

export function telemetryAgeLabel(iso: string | null | undefined, now: number): string {
  if (!iso) return "Awaiting GPS";
  const timestamp = Date.parse(iso);
  if (!Number.isFinite(timestamp)) return "Awaiting GPS";
  const seconds = Math.max(0, Math.floor((now - timestamp) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  return `${Math.floor(seconds / 3600)}h ago`;
}

export function zuluTimeLabel(iso: string | null | undefined, pending = "—"): string {
  if (!iso) return pending;
  const timestamp = Date.parse(iso);
  return Number.isFinite(timestamp) ? `${new Date(timestamp).toISOString().slice(11, 16)}Z` : pending;
}

export function etaRemainingLabel(iso: string | null | undefined, now: number): string {
  if (!iso) return "After departure";
  const timestamp = Date.parse(iso);
  if (!Number.isFinite(timestamp)) return "ETA unavailable";
  const minutes = Math.ceil((timestamp - now) / 60000);
  if (minutes <= 0) return "ETA passed";
  if (minutes < 60) return `${minutes}m remaining`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m remaining`;
}
