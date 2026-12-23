/**
 * CR-101 (docs/sql/0196): Commodity warehouse — goods ordered from local factories during a production boom, stored at your own
 * FBO with the paid warehouse module (docs/sql/0202) with a locked bonus. One read (my_warehouses) for /bases; the destination list is read only when the
 * window opens. No polling: tranches arrive on a 15-minute server tick, so the window offers a manual refresh instead.
 * Every rule and every SC is decided in SQL; this file only formats.
 */
import { queryOptions } from "@tanstack/react-query";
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
export type WarehouseShipment = { id: string; category: FreightCategory; kg: number; destination: string; status: "PENDING" | "IN_FLIGHT" | "DELIVERED" | "RETURNED" | "LOST"; flight_id: string | null; created_at: string };
export type WarehouseAircraft = { id: string; registration: string; model: string; is_freighter: boolean; cargo_kg: number; pax: number };
export type ShipmentQuote = {
  error: string | null;
  passengers?: number;
  cargo_kg?: number;
  revenue?: number;
  cargo_revenue?: number;
  net?: number;
  distance_nm?: number;
  minutes?: number;
  available_payload_kg?: number;
  warehouse?: { category: FreightCategory; kg: number; locked_pct: number; live_pct: number; bonus_pct: number; unit_revenue: number; boom_credit_kg: number };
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

export type ShipmentInput = { aircraft: string; destination: string; category: FreightCategory; kg: number; passengers: number | null; flightNumber: string };

/** Exact price of a warehouse load (same SQL pricing as the dispatch, nothing is written). */
export async function quoteShipment(i: ShipmentInput) {
  const { data, error } = await supabase.rpc("warehouse_shipment_quote" as never, {
    p_aircraft: i.aircraft, p_destination: i.destination, p_category: i.category, p_kg: i.kg, p_target_fuel_gal: null, p_passengers: i.passengers,
  } as never);
  if (error) throw new Error(error.message);
  return data as unknown as ShipmentQuote;
}

/** Same steps as /dispatch: settle due obligations, dispatch, then mark the flight for ACARS. */
export async function dispatchShipment(i: ShipmentInput) {
  const sync = await supabase.rpc("process_due_obligations" as never);
  if (sync.error) throw new Error(sync.error.message);
  const { data, error } = await supabase.rpc("dispatch_warehouse_shipment" as never, {
    p_aircraft: i.aircraft, p_destination: i.destination, p_flight_number: i.flightNumber, p_category: i.category, p_kg: i.kg,
    p_target_fuel_gal: null, p_passengers: i.passengers,
  } as never);
  if (error) throw new Error(error.message);
  const fid = data as unknown as string;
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

export const pct = (v: number) => `${Math.round(v * 1000) / 10}%`;
export const shelfLabel = (h: number) => (h <= 0 ? "cannot be stored" : h % 24 === 0 ? `${h / 24} days` : `${h} h`);
