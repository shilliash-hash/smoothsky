/**
 * CR-101 (docs/sql/0196): Commodity warehouse — goods ordered from local factories during a production boom, stored at your own
 * FBO with the paid warehouse module (docs/sql/0202) with a locked bonus. One read (my_warehouses) for /bases; the destination list is read only when the
 * window opens. No polling: tranches arrive on a 15-minute server tick, so the window offers a manual refresh instead.
 * Every rule and every SC is decided in SQL; this file only formats.
 */
import { queryOptions } from "@tanstack/react-query";
import type { FuelQuote } from "@/lib/mission-fuel";
import type { RouteWaypoint } from "@/lib/route-waypoints";
import { supabase } from "@/integrations/supabase/client";
import { FREIGHT_CATEGORIES, type FreightCategory } from "@/lib/freight-matrix";

export type WarehouseLot = {
  id: string;
  category: FreightCategory;
  kg: number;
  kg_left: number;
  kg_reserved: number;
  kg_expired: number;
  locked_pct: number;
  produced_at: string;
  expires_at: string;
  status: "STORED" | "EMPTY" | "EXPIRED";
};
export type WarehouseOrder = {
  id: string;
  category: FreightCategory;
  kg_ordered: number;
  kg_delivered: number;
  tranches: number;
  tranches_done: number;
  next_at: string;
  fee_sc: number;
  status: "ACTIVE" | "COMPLETED" | "CANCELLED";
  created_at: string;
};
export type WarehouseHub = {
  icao: string;
  base_type: "MAIN" | "SATELLITE";
  level: number;
  /** Can order now: module built and airport level high enough. */
  eligible: boolean;
  /** 0202: the paid module is built. undefined before that migration (then only the airport level decides). */
  installed?: boolean;
  fob_id?: string;
  closing: boolean;
  capacity: number;
  stored: number;
  reserved: number;
  incoming: number;
  exports: FreightCategory[];
  boom: { starts_at: string; expires_at: string; active: boolean; ordered_kg: number } | null;
  lots: WarehouseLot[];
  orders: WarehouseOrder[];
  shipments?: WarehouseShipment[];
  /** Your aircraft parked here and available. */
  aircraft?: WarehouseAircraft[];
};
export type WarehouseShipment = { id: string; category: FreightCategory; kg: number; lines?: LoadLine[] | null; market_kg?: number; destination: string; status: "PENDING" | "IN_FLIGHT" | "DELIVERED" | "RETURNED" | "LOST"; flight_id: string | null; created_at: string };
export type WarehouseAircraft = { id: string; registration: string; model: string; is_freighter: boolean; cargo_kg: number; pax: number };
/** CR-110: tank, fuel_market, weight_budget and fuel_cost arrive with docs/sql/0207; without them the fuel panel stays hidden. */
export type ShipmentQuote = FuelQuote & {
  fuel_cost?: number;
  error: string | null;
  passengers?: number;
  cargo_kg?: number;
  cargo_capacity_kg?: number;
  revenue?: number;
  cargo_revenue?: number;
  net?: number;
  distance_nm?: number;
  minutes?: number;
  available_payload_kg?: number;
  warehouse?: { category: FreightCategory; kg: number; locked_pct: number; live_pct: number; bonus_pct: number; unit_revenue: number; boom_credit_kg: number;
    revenue: number; market_kg: number; market_revenue: number; lines: { category: FreightCategory; kg: number; locked_pct: number; live_pct: number; bonus_pct: number; revenue: number }[] };
};
export type WarehouseRules = {
  min_level: number;
  setup_sc?: number;
  upkeep_sc?: number;
  capacity_kg: number;
  per_boom_kg: number;
  tranches: number;
  tranche_hours: number;
  fee_pct: number;
  fee_ref_nm: number;
  /** Order fee per kg before the category multiplier. */
  fee_per_kg_base: number;
  locked_pct: number;
  radius_nm: number;
  boom_credit?: number;
};
export type WarehouseBoard = {
  enabled: boolean;
  eligible: boolean;
  /** false until part B (shipping from the warehouse) is on the server. */
  shipping?: boolean;
  /** docs/sql/0203: several goods and a market top-up in one flight. */
  mixed?: boolean;
  hubs: WarehouseHub[];
  categories?: Record<FreightCategory, { shelf_h: number; multiplier: number }>;
  rules?: WarehouseRules;
  server_time: string;
};
export type WarehouseDestination = {
  icao: string;
  name: string;
  nm: number;
  needs: FreightCategory[];
  demand_pct: number;
  market_pct: number;
  bonus_pct: number;
  boom: boolean;
  est_per_kg: number;
};

export const WAREHOUSE_KEY = ["warehouse"] as const;
const missingFn = (e: { code?: string; message?: string }) =>
  e.code === "PGRST202" || e.code === "42883" || /could not find the function/i.test(e.message ?? "");

/** null before migration 0196 is on the server: the warehouse section then shows nothing. */
export const warehouseQuery = queryOptions({
  queryKey: WAREHOUSE_KEY,
  queryFn: async () => {
    const { data, error } = await supabase.rpc("my_warehouses" as never);
    if (error) {
      if (missingFn(error)) return null;
      throw new Error(error.message);
    }
    return data as unknown as WarehouseBoard;
  },
  staleTime: 10 * 60_000,
  gcTime: 60 * 60_000,
  refetchInterval: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
});

/** Read when the warehouse window opens; the freight market moves on a 12 h cycle. */
export const warehouseDestinationsQuery = (icao: string, enabled: boolean) =>
  queryOptions({
    queryKey: ["warehouse-destinations", icao],
    enabled,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("warehouse_destinations" as never, { p_icao: icao } as never);
      if (error) {
        if (missingFn(error)) return [] as WarehouseDestination[];
        throw new Error(error.message);
      }
      return (data ?? []) as unknown as WarehouseDestination[];
    },
    staleTime: 10 * 60_000,
    refetchInterval: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

/** CR-148 (docs/sql/0233): one airport typed by its ICAO code. OK has every WarehouseDestination field, so it opens the same Ship window. */
export type WarehouseCheckHead = { icao: string; name: string; nm: number; imports: FreightCategory[]; runway_ft: number | null; surface: string | null };
export type WarehouseCheck =
  | ({ status: "OK" } & WarehouseCheckHead & WarehouseDestination)
  | ({ status: "NO_MATCH" } & WarehouseCheckHead)
  | ({ status: "TOO_CLOSE"; min_nm: number } & WarehouseCheckHead)
  | { status: "NOT_FOUND" | "UNAVAILABLE" };

/** Airport codes as typed: capitals, digits and "-" (small fields have codes such as US-0123). */
export const cleanIcao = (v: string) => v.toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 10);
export const validIcao = (v: string) => /^[A-Z0-9-]{2,10}$/.test(v);

/**
 * Read once per airport after Check is pressed, never while typing. The goods in stock are part of the key: when a category arrives or sells out,
 * the answer is read again.
 */
export const warehouseCheckQuery = (hub: string, icao: string | null, stock: readonly FreightCategory[]) =>
  queryOptions({
    queryKey: ["warehouse-check", hub, icao, [...stock].sort().join()],
    enabled: !!icao,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("warehouse_check_destination" as never, { p_icao: hub, p_destination: icao } as never);
      if (error) throw new Error(missingFn(error) ? "This check is not available yet." : error.message);
      return data as unknown as WarehouseCheck;
    },
    staleTime: 10 * 60_000,
    retry: false,
    refetchInterval: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

/** Why goods cannot go to this airport; null when they can. */
export function checkMessage(c: WarehouseCheck, icao: string): string | null {
  switch (c.status) {
    case "OK": return null;
    case "NOT_FOUND": return `No airport with the code ${icao}.`;
    case "UNAVAILABLE": return "The warehouse is not available right now.";
    case "TOO_CLOSE": return c.nm === 0 ? `${c.icao} is this hub.` : `${c.icao} is ${c.nm} NM away. Warehouse goods need at least ${c.min_nm} NM.`;
    case "NO_MATCH": return c.imports.length ? `${c.icao} imports ${c.imports.map(categoryLabel).join(" and ")}. You have none of these in stock.` : `${c.icao} does not import any goods.`;
  }
}

export async function placeFactoryOrder(icao: string, category: FreightCategory, kg: number) {
  const { data, error } = await supabase.rpc("warehouse_order" as never, { p_icao: icao, p_category: category, p_kg: kg } as never);
  if (error) throw new Error(error.message);
  return data as unknown as { order_id: string; fee: number; tranches: number; interval_minutes: number; locked_pct: number };
}

export const kgLabel = (n: number) => `${Math.round(n).toLocaleString("en-GB").replace(/,/g, " ")} kg`;

/** Goods that are still in a warehouse or on their way: they can be shipped even when new orders are not possible. */
export const hasGoods = (h: Pick<WarehouseHub, "stored" | "reserved" | "incoming">) => h.stored + h.reserved + h.incoming > 0;

/** 0202: buy the warehouse module of one FBO (price and every check live in SQL). */
export async function installWarehouse(base: string) {
  const { data, error } = await supabase.rpc("install_warehouse_module" as never, { p_base: base } as never);
  if (error) throw new Error(error.message);
  return data as unknown as { fob_id: string; airport: string; cost: number; weekly_upkeep: number; capacity_kg: number; balance_after: number };
}

export type LoadLine = { category: FreightCategory; kg: number };
/** marketKg: kg from the airport pool on top of the goods; null (quote only) = as much as fits. */
export type ShipmentInput = { aircraft: string; destination: string; lines: LoadLine[]; marketKg: number | null; passengers: number | null; flightNumber: string; targetFuelGal: number | null; routeWaypoints?: RouteWaypoint[] | undefined };

/** Exact price of a warehouse load with an optional top-up from the airport pool (same SQL pricing as the dispatch, nothing is written). */
export async function quoteShipment(i: ShipmentInput) {
  const { data, error } = await supabase.rpc("warehouse_load_quote" as never, {
    p_aircraft: i.aircraft, p_destination: i.destination, p_lines: i.lines, p_market_kg: i.marketKg, p_target_fuel_gal: i.targetFuelGal, p_passengers: i.passengers,
  } as never);
  if (error) throw new Error(error.message);
  return data as unknown as ShipmentQuote;
}

/** Same steps as /dispatch: settle due obligations, dispatch, then mark the flight for ACARS. */
export async function dispatchShipment(i: ShipmentInput) {
  const sync = await supabase.rpc("process_due_obligations" as never);
  if (sync.error) throw new Error(sync.error.message);
  const { data, error } = await supabase.rpc("dispatch_warehouse_load" as never, {
    p_aircraft: i.aircraft, p_destination: i.destination, p_flight_number: i.flightNumber, p_lines: i.lines, p_market_kg: i.marketKg ?? 0,
    p_target_fuel_gal: i.targetFuelGal, p_passengers: i.passengers,
  } as never);
  if (error) throw new Error(error.message);
  const fid = data as unknown as string;
  // Visual-only SimBrief route; a failure here must not undo a successful dispatch.
  if (i.routeWaypoints) await supabase.rpc("set_flight_route", { p_flight: fid, p_waypoints: i.routeWaypoints as never });
  const mark = await supabase.rpc("mark_flight_acars" as never, { p_flight: fid } as never);
  // The flight exists already; /dispatch would surface this, here the warehouse window reports it without undoing the dispatch.
  if (mark.error) console.warn("mark_flight_acars", mark.error.message);
  return fid;
}

export const categoryLabel = (c: FreightCategory) => FREIGHT_CATEGORIES[c]?.label ?? c;
export const categoryShort = (c: FreightCategory) => FREIGHT_CATEGORIES[c]?.short ?? c;

/** Mirrors the SQL fee: fee_pct × kg × base value at the reference distance × category multiplier. */
export const factoryFee = (rules: Pick<WarehouseRules, "fee_per_kg_base">, multiplier: number, kg: number) =>
  Math.round(rules.fee_per_kg_base * multiplier * Math.max(0, kg) * 100) / 100;

/** kg the player may still order now at this hub (per-boom limit and free space). */
export function orderRoom(hub: WarehouseHub, rules: Pick<WarehouseRules, "per_boom_kg">) {
  const boomLeft = hub.boom?.active ? Math.max(0, rules.per_boom_kg - hub.boom.ordered_kg) : 0;
  const space = Math.max(0, hub.capacity - hub.stored - hub.reserved - hub.incoming);
  return Math.min(boomLeft, space);
}

/** "in 9 h", "in 2 d 14 h", "expired". */
export function timeLeft(iso: string, now: number) {
  const ms = Date.parse(iso) - now;
  if (ms <= 0) return "expired";
  const h = Math.floor(ms / 3_600_000);
  if (h < 1) return `in ${Math.max(1, Math.floor(ms / 60_000))} min`;
  const d = Math.floor(h / 24);
  return d > 0 ? `in ${d} d ${h % 24} h` : `in ${h} h`;
}

export type StockRow = { key: string; category: FreightCategory; locked_pct: number; kg: number; reserved: number; lots: number; firstKg: number; firstAt: string; lastAt: string };
/**
 * In stock, one row per kind of goods. View only: lots stay separate in the database, each with its own shelf life, and the oldest ships first.
 * Goods with a different locked bonus get their own row, so the bonus shown is always exact.
 */
export function stockRows(lots: WarehouseLot[], now: number): StockRow[] {
  const rows = new Map<string, StockRow>();
  const live = lots.filter(l => l.status === "STORED" && Date.parse(l.expires_at) > now && l.kg_left + l.kg_reserved > 0)
    .sort((a, b) => Date.parse(a.expires_at) - Date.parse(b.expires_at));
  for (const l of live) {
    const key = `${l.category}:${l.locked_pct}`;
    const r = rows.get(key) ?? { key, category: l.category, locked_pct: l.locked_pct, kg: 0, reserved: 0, lots: 0, firstKg: 0, firstAt: l.expires_at, lastAt: l.expires_at };
    r.reserved += l.kg_reserved;
    if (l.kg_left > 0) {
      if (r.lots === 0) { r.firstAt = l.expires_at; r.firstKg = l.kg_left; }
      r.kg += l.kg_left; r.lots += 1; r.lastAt = l.expires_at;
    }
    rows.set(key, r);
  }
  return [...rows.values()];
}

export type ArrivingRow = { category: FreightCategory; kg: number; left: number; nextAt: string };
/** Running factory orders, one row per kind of goods. */
export function arrivingRows(orders: WarehouseOrder[]): ArrivingRow[] {
  const rows = new Map<FreightCategory, ArrivingRow>();
  for (const o of orders) {
    if (o.status !== "ACTIVE") continue;
    const r = rows.get(o.category) ?? { category: o.category, kg: 0, left: 0, nextAt: o.next_at };
    r.kg += o.kg_ordered - o.kg_delivered; r.left += o.tranches - o.tranches_done;
    if (Date.parse(o.next_at) < Date.parse(r.nextAt)) r.nextAt = o.next_at;
    rows.set(o.category, r);
  }
  return [...rows.values()];
}

export type LoadChoice = { category: FreightCategory; stock: number; on: boolean; kg: string };
/**
 * Goods chosen in the Ship window → lines for the server. An empty kg field means "as much as fits": the rest of the hold, in the order
 * shown, after every amount typed by hand.
 */
export function loadLines(choices: LoadChoice[], holdKg: number) {
  const on = choices.filter(c => c.on && c.stock > 0);
  let free = Math.max(0, Math.floor(holdKg) - on.reduce((a, c) => a + (c.kg === "" ? 0 : Number(c.kg)), 0));
  const lines: LoadLine[] = [];
  let error: string | null = null;
  for (const c of on) {
    const kg = c.kg === "" ? Math.min(c.stock, free) : Number(c.kg);
    if (c.kg === "") free -= kg;
    else if (kg > c.stock) error ??= `Only ${kgLabel(c.stock)} of ${categoryLabel(c.category)} is in the warehouse.`;
    if (kg > 0) lines.push({ category: c.category, kg });
  }
  const total = lines.reduce((a, l) => a + l.kg, 0);
  if (total > holdKg) error ??= `The hold takes at most ${kgLabel(holdKg)}.`;
  return { lines, total, error };
}

export const pct = (v: number) => `${Math.round(v * 1000) / 10}%`;
export const shelfLabel = (h: number) => (h <= 0 ? "cannot be stored" : h % 24 === 0 ? `${h / 24} days` : `${h} h`);
