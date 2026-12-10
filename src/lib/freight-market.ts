import type { FreightCategory } from "./freight-matrix";

export type FreightMarket = {
  version: 1;
  pricing: "FROZEN_AT_DISPATCH";
  origin_icao: string;
  destination_icao: string;
  supply_pct: number;
  demand_pct: number;
  supply_min_pct: number;
  supply_max_pct: number;
  cycle_hours: number;
  supply_cycle_start: string;
  supply_cycle_end: string;
  supply_seconds_remaining: number;
  demand_cycle_start: string;
  demand_cycle_end: string;
  demand_seconds_remaining: number;
  origin_stock_kg: number;
  destination_stock_kg: number;
  destination_capacity_kg: number;
  destination_full: boolean;
  specialist_available_kg: number;
  specialist_category: FreightCategory | null;
  category_multiplier: number;
  air_mail_multiplier: number;
  match_categories: FreightCategory[];
  selected_match: boolean;
  boom_active: boolean;
  demand_bonus_pct: number;
};

export type FreightLoad = {
  specialist_kg: number;
  air_mail_kg: number;
  category: FreightCategory | null;
  category_multiplier: number;
  demand_bonus_pct: number;
  specialist_unit_revenue: number;
  air_mail_unit_revenue: number;
  specialist_revenue: number;
  air_mail_revenue: number;
  /** CR-43 dedicated freighters: marginal rate above the threshold (exact mirror of SQL flight_quote_freighter). */
  degressive_threshold_kg?: number;
  degressive_factor?: number;
};

/** Effective/actual kg ratio for the freighter degressive rate; 1 for belly cargo. */
export function degressiveScale(cargoKg: number, thresholdKg?: number | null, factor?: number | null): number {
  const kg = Math.max(0, cargoKg);
  if (!kg || thresholdKg == null || factor == null) return 1;
  const effective = Math.min(kg, thresholdKg) + factor * Math.max(0, kg - thresholdKg);
  return effective / kg;
}

export const money = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

/** FNV-1a 32-bit — exact mirror of SQL freight_market_hash(). */
export function freightMarketHash(text: string): number {
  let hash = 0x811c9dc5;
  for (const character of text) {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Independent, phase-shifted deterministic windows; no database state or timers required. */
export function freightCycleSignal(icao: string, kind: "supply" | "demand", cycleHours: number, at: Date) {
  const cycleSeconds = Math.max(4, Math.min(48, Math.round(cycleHours))) * 3600;
  const epochSeconds = Math.floor(at.getTime() / 1000);
  const offsetSeconds = freightMarketHash(`${icao.toUpperCase()}|${kind}|phase`) % cycleSeconds;
  const phase = ((epochSeconds + offsetSeconds) % cycleSeconds + cycleSeconds) % cycleSeconds;
  const windowIndex = Math.floor((epochSeconds + offsetSeconds) / cycleSeconds);
  const ratio = freightMarketHash(`${icao.toUpperCase()}|${kind}|${windowIndex}`) / 4294967295;
  return {
    ratio,
    cycleStart: new Date((epochSeconds - phase) * 1000),
    cycleEnd: new Date((epochSeconds - phase + cycleSeconds) * 1000),
    secondsRemaining: cycleSeconds - phase,
    phaseOffsetSeconds: offsetSeconds,
  };
}

/** Specialist freight first; Air Mail fills only the remainder. */
export function priceFreightLoad(cargoKg: number, market: FreightMarket, load: FreightLoad): FreightLoad {
  const specialistKg = Math.min(Math.max(0, Math.floor(cargoKg)), Math.max(0, Math.floor(market.specialist_available_kg)));
  const airMailKg = Math.max(0, Math.floor(cargoKg)) - specialistKg;
  const scale = degressiveScale(specialistKg + airMailKg, load.degressive_threshold_kg, load.degressive_factor);
  return {
    ...load,
    specialist_kg: specialistKg,
    air_mail_kg: airMailKg,
    specialist_revenue: money(specialistKg * load.specialist_unit_revenue * scale),
    air_mail_revenue: money(airMailKg * load.air_mail_unit_revenue * scale),
  };
}

export function freightLoadRevenue(load: FreightLoad): number {
  const scale = degressiveScale(load.specialist_kg + load.air_mail_kg, load.degressive_threshold_kg, load.degressive_factor);
  return money(load.specialist_kg * load.specialist_unit_revenue * scale + load.air_mail_kg * load.air_mail_unit_revenue * scale);
}

