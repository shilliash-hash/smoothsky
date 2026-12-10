import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { AirportRow } from "./airport-search";
import { sanitizeSearch, MIN_SEARCH_CHARS } from "./airport-search";
import { DISPATCH_SEARCH_DEBOUNCE_MS } from "./dispatch-airports";

export type DestinationDeal = AirportRow & {
  distance_nm: number;
  estimated_revenue: number | null;
  estimated_margin: number | null;
  estimate_error: string | null;
  is_fbo: boolean;
  tankering_savings_per_gal?: number;
  destination_fuel_available?: boolean;
  /** CR-33: set by get_route_board when both endpoints have a freight_code. */
  freight_branch?: string;
  industry_match?: boolean;
  /** CR-38: Route Board display flag; the money is frozen in the dispatch quote. */
  remote_boost?: boolean;
  remote_boost_pct?: number;
  /** CR-42: paved runway long enough for this aircraft (Route Board only). */
  runway_paved?: boolean;
};
export type DestinationAlternative = DestinationDeal & {
  distance_from_target_nm: number;
  margin_diff_vs_target: number | null;
};

export function useDispatchDeals(aircraftId: string | undefined, originIcao: string | undefined, tiers: readonly number[], search: string, cargoKg: number, allCargo: boolean, rulesKey: string, passengers: number | null = null, targetFuel: number | null = null) {
  const [debounced, setDebounced] = useState(search);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(search), DISPATCH_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [search]);
  const query = sanitizeSearch(debounced);
  const searchPending = sanitizeSearch(search) !== query;
  const result = useQuery({
    queryKey: ["dispatch-deals", aircraftId, originIcao, tiers.join(","), query.length >= MIN_SEARCH_CHARS ? query : "", cargoKg, allCargo, rulesKey, passengers, targetFuel],
    enabled: !!aircraftId && tiers.length > 0,
    staleTime: 5 * 60_000,
    refetchInterval: false,
    refetchIntervalInBackground: false,
    queryFn: async (): Promise<DestinationDeal[]> => {
      if (!aircraftId) return [];
      const { data, error } = await supabase.rpc("get_dispatch_destination_deals_loaded", {
        p_aircraft_id: aircraftId, p_tiers: [...tiers], p_cargo_kg: cargoKg, p_all_cargo: allCargo,
        ...(passengers !== null ? { p_passengers: passengers } : {}), ...(targetFuel !== null ? { p_target_fuel_gal: targetFuel } : {}),
        ...(query.length >= MIN_SEARCH_CHARS ? { p_query: query } : {}),
      });
      if (error) throw error;
      return (data ?? []).map(row => ({
        ...(row.airport as unknown as AirportRow),
        distance_nm: Number(row.distance_nm), is_fbo: row.is_fbo,
        estimated_revenue: row.estimated_revenue == null ? null : Number(row.estimated_revenue),
        estimated_margin: row.estimated_margin == null ? null : Number(row.estimated_margin),
        estimate_error: row.estimate_error ?? null,
      }));
    },
  });
  return { ...result, searchPending };
}

export function useDestinationAlternatives(aircraftId: string | undefined, originIcao: string | undefined, target: string, tiers: readonly number[], cargoKg: number, allCargo: boolean, rulesKey: string, passengers: number | null = null, targetFuel: number | null = null) {
  return useQuery({
    queryKey: ["dispatch-alternatives", aircraftId, originIcao, target, tiers.join(","), cargoKg, allCargo, rulesKey, passengers, targetFuel],
    enabled: !!aircraftId && !!target && tiers.length > 0,
    staleTime: 5 * 60_000,
    refetchInterval: false,
    refetchIntervalInBackground: false,
    queryFn: async (): Promise<DestinationAlternative[]> => {
      if (!aircraftId || !target) return [];
      const { data, error } = await supabase.rpc("get_destination_alternatives_loaded", {
        p_aircraft_id: aircraftId, p_target_icao: target, p_radius_nm: 150,
        p_tiers: [...tiers], p_cargo_kg: cargoKg, p_all_cargo: allCargo,
        ...(passengers !== null ? { p_passengers: passengers } : {}), ...(targetFuel !== null ? { p_target_fuel_gal: targetFuel } : {}),
      });
      if (error) throw error;
      return (data ?? []).map(row => ({
        ...(row.airport as unknown as AirportRow), is_fbo: false,
        distance_nm: Number(row.distance_nm), distance_from_target_nm: Number(row.distance_from_target_nm),
        estimated_revenue: row.estimated_revenue == null ? null : Number(row.estimated_revenue),
        estimated_margin: row.estimated_margin == null ? null : Number(row.estimated_margin),
        margin_diff_vs_target: row.margin_diff_vs_target == null ? null : Number(row.margin_diff_vs_target),
        estimate_error: row.estimate_error ?? null,
      }));
    },
  });
}
export type FuelSignal = "tankering" | "no-fuel" | null;
export type FuelSignalRow = { icao: string; tankering_savings_per_gal: number; destination_fuel_available: boolean };

/** No fuel at destination outranks price advantage; tiny price gaps are not worth a marker. */
export function fuelSignal(row: FuelSignalRow | undefined, minSavingsPerGal = 0.01): FuelSignal {
  if (!row) return null;
  if (!row.destination_fuel_available) return "no-fuel";
  return row.tankering_savings_per_gal >= minSavingsPerGal ? "tankering" : null;
}

/** Fuel fields ride along on each list row (from the same SQL quote), like Industry Match. */
export function fuelRowFromDeal(d: { icao: string; tankering_savings_per_gal?: number | string; destination_fuel_available?: boolean } | undefined): FuelSignalRow | undefined {
  if (!d || d.destination_fuel_available === undefined) return undefined;
  return { icao: d.icao, tankering_savings_per_gal: Number(d.tankering_savings_per_gal ?? 0), destination_fuel_available: !!d.destination_fuel_available };
}

/** Dispatch 2.0 Route Board: 30 hourly contracts per aircraft; cached until the next UTC hour (no polling). */
export function useRouteBoard(aircraftId: string | undefined, originIcao: string | undefined, hourBucket: number, enabled: boolean) {
  return useQuery({
    queryKey: ["route-board", aircraftId, originIcao, hourBucket],
    enabled: enabled && !!aircraftId,
    staleTime: Math.max(1_000, 3_600_000 - (Date.now() % 3_600_000)),
    gcTime: 3_600_000,
    refetchOnMount: false,
    refetchInterval: false,
    refetchOnWindowFocus: false,
    queryFn: async (): Promise<DestinationDeal[]> => {
      if (!aircraftId) return [];
      // RPC from supabase/migrations/0102_dispatch_2_route_board.sql (not yet in generated types).
      const rpc = supabase.rpc as unknown as (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: Error | null }>;
      const { data, error } = await rpc.call(supabase, "get_route_board", { p_aircraft_id: aircraftId });
      if (error) throw error;
      return ((data ?? []) as { airport: unknown; distance_nm: number; is_fbo: boolean; estimated_revenue: number | null; estimated_margin: number | null; estimate_error: string | null }[]).map(row => {
        const ap = row.airport as AirportRow & { freight_branch?: string; industry_match?: boolean; remote_boost?: boolean; remote_boost_pct?: number; runway_paved?: boolean };
        return {
          ...ap,
          distance_nm: Number(row.distance_nm), is_fbo: row.is_fbo,
          estimated_revenue: row.estimated_revenue == null ? null : Number(row.estimated_revenue),
          estimated_margin: row.estimated_margin == null ? null : Number(row.estimated_margin),
          estimate_error: row.estimate_error ?? null,
          ...(ap.freight_branch !== undefined ? { freight_branch: ap.freight_branch, industry_match: Boolean(ap.industry_match) } : {}),
          remote_boost: ap.remote_boost === true, remote_boost_pct: Number(ap.remote_boost_pct ?? 0),
          ...(ap.runway_paved !== undefined ? { runway_paved: ap.runway_paved === true } : {}),
        };
      });
    },
  });
}

/** CR-42: zero-query Route Board quick filters over the frozen hourly list. */
export type BoardQuickFilter = { pavedOnly: boolean; t2Plus: boolean };
export function applyBoardQuickFilter<T extends { size: number; runway_paved?: boolean; longest_paved_ft?: number | null }>(rows: readonly T[], f: BoardQuickFilter): T[] {
  return rows.filter(row => (!f.t2Plus || row.size >= 2) && (!f.pavedOnly || (row.runway_paved ?? (row.longest_paved_ft ?? 0) > 0)));
}
/** CR-38: "Remote +10%" label from the frozen percentage. */
export const remoteBoostLabel = (pct: number | undefined) => `Remote +${Math.round(Number(pct ?? 0) * 100)}%`;
