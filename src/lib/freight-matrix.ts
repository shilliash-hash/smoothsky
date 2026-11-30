/** CR-18 stage 1: deterministic airport industry profiles (presentation only, no pricing effect yet). */
export type FreightCategory = "PERISHABLE" | "MINING_OFFSHORE" | "ELECTRONICS" | "AEROSPACE_AUTO" | "PHARMA_COLD" | "ECOMMERCE_LUXURY";
export type ProfileAirport = { icao: string; lat: number; lon: number; size: number; country?: string | null; elevation_ft?: number | null };
export type IndustryProfile = { exports: FreightCategory[]; imports: FreightCategory[]; airMailKg: [number, number] };

export const FREIGHT_CATEGORIES: Record<FreightCategory, { label: string; short: string; multiplier: number }> = {
  PERISHABLE: { label: "Fresh Seafood & Perishables", short: "Perishables", multiplier: 1.25 },
  MINING_OFFSHORE: { label: "Offshore & Heavy Industry", short: "Heavy Industry", multiplier: 1.35 },
  ELECTRONICS: { label: "Precision Electronics", short: "Electronics", multiplier: 1.4 },
  AEROSPACE_AUTO: { label: "Aerospace & Auto Parts", short: "Aero & Auto", multiplier: 1.3 },
  PHARMA_COLD: { label: "Pharma & Cold Chain", short: "Pharma", multiplier: 1.5 },
  ECOMMERCE_LUXURY: { label: "E-Commerce & Express Luxury", short: "E-Commerce", multiplier: 1.2 },
};
const ALL = Object.keys(FREIGHT_CATEGORIES) as FreightCategory[];
const COASTAL = new Set(["NO", "IS", "JP", "NZ", "PH", "ID", "FO", "GL", "FJ", "CL", "BS", "CU", "JM", "MV", "PG"]);
const INDUSTRIAL_PREFIX = ["ED", "EP", "LK", "LZ", "LH", "RJ", "RK", "ZS", "ZG", "K", "C"];

/** FNV-1a 32-bit — stable across devices. */
export function freightSeed(icao: string): number {
  let h = 0x811c9dc5;
  for (const ch of `${icao.toUpperCase()}_freight_matrix`) { h ^= ch.charCodeAt(0); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

export function airMailRange(size: number): [number, number] {
  if (size <= 2) return [50, 150];
  if (size <= 4) return [300, 1500];
  return [3000, 12000];
}

export function industryProfile(a: ProfileAirport): IndustryProfile {
  const seed = freightSeed(a.icao);
  const w: Record<FreightCategory, number> = { PERISHABLE: 1, MINING_OFFSHORE: 1, ELECTRONICS: 1, AEROSPACE_AUTO: 1, PHARMA_COLD: 1, ECOMMERCE_LUXURY: 1 };
  const absLat = Math.abs(a.lat);
  if ((a.country && COASTAL.has(a.country.toUpperCase())) || absLat > 55) { w.PERISHABLE += 3; w.MINING_OFFSHORE += 2; }
  if ((a.elevation_ft ?? 0) > 3000 || absLat > 60 || (absLat > 18 && absLat < 32)) w.MINING_OFFSHORE += 3;
  if (a.size >= 5) { w.ELECTRONICS += 3; w.PHARMA_COLD += 2; w.ECOMMERCE_LUXURY += 3; } else { w.ELECTRONICS -= 0.5; w.ECOMMERCE_LUXURY -= 0.3; }
  if (INDUSTRIAL_PREFIX.some(p => a.icao.toUpperCase().startsWith(p))) w.AEROSPACE_AUTO += 2.5;
  // Seeded jitter keeps neighbouring airports distinct without changing the geographic identity.
  const score = (c: FreightCategory, salt: number) => w[c] + ((seed >>> (salt * 3)) % 97) / 40;
  const ranked = [...ALL].sort((x, y) => score(y, ALL.indexOf(y)) - score(x, ALL.indexOf(x)) || x.localeCompare(y));
  const exportCount = a.size >= 4 || seed % 2 === 0 ? 2 : 1;
  const exports = ranked.slice(0, exportCount);
  // Imports are what the airport lacks: weakest local categories, rotated by the seed.
  const pool = ranked.slice(exportCount).reverse();
  const importCount = a.size >= 3 || (seed >>> 8) % 2 === 0 ? 2 : 1;
  const start = (seed >>> 16) % 2;
  const imports = [...pool.slice(start), ...pool.slice(0, start)].slice(0, importCount);
  return { exports, imports, airMailKg: airMailRange(a.size) };
}

/** Exports from A that B demands — a bonus signal only, never a restriction. */
export function industryMatch(origin: IndustryProfile, dest: IndustryProfile): FreightCategory[] {
  return origin.exports.filter(c => dest.imports.includes(c));
}

/** CR-18 stage 2: mirrors SQL apply_freight_bonus(). Match and boom add once each, capped; never stacks per flight. */
export type FreightBonusConfig = { highDemand: number; boomRate: number; maxMultiplier: number };
export function freightBonusPct(matched: boolean, boomActive: boolean, cfg: FreightBonusConfig): number {
  const raw = (matched ? cfg.highDemand : 0) + (boomActive ? cfg.boomRate : 0);
  return Math.min(raw, Math.max(0, cfg.maxMultiplier - 1));
}
