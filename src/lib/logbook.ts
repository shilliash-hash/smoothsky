import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";

function settlementNumber(settlement: Json | null, key: string): number | null {
  if (!settlement || typeof settlement !== "object" || Array.isArray(settlement)) return null;
  const value = settlement[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function logbookResult(flight: { settlement: Json | null; estimated_minutes: number }) {
  return {
    hours: (settlementNumber(flight.settlement, "minutes") ?? flight.estimated_minutes) / 60,
    net: settlementNumber(flight.settlement, "net"),
  };
}

export const LOGBOOK_PAGE_SIZE = 20;

// List rows carry only the two settlement numbers shown in the table. Full settlement,
// estimate, telemetry and divert_state are loaded by FlightDebrief only when opened.
const LOGBOOK_COLUMNS = "id, aircraft_id, completed_at, flight_number, origin_icao, destination_icao, distance_nm, estimated_minutes, passengers, settled_minutes:settlement->minutes, settled_net:settlement->net, aircraft:fleet_aircraft!flights_aircraft_id_fkey(registration, type:aircraft_types(manufacturer, model))" as const;

type LogbookCursor = { completedAt: string; id: string } | null;

/** Keyset pages (completed_at DESC, id DESC) backed by idx_flights_logbook_keyset (docs/sql/0112). */
export const logbookPageQuery = (companyId: string, aircraftId: string | null) => infiniteQueryOptions({
  queryKey: ["flight-logbook", companyId, "page", aircraftId ?? "all"],
  initialPageParam: null as LogbookCursor,
  // Completed flights are immutable; arrivals invalidate ["flight-logbook", companyId] from Dashboard.
  staleTime: 10 * 60_000,
  queryFn: async ({ pageParam }) => {
    let query = supabase.from("flights").select(LOGBOOK_COLUMNS)
      .eq("company_id", companyId)
      .eq("status", "COMPLETED")
      .not("completed_at", "is", null);
    if (aircraftId) query = query.eq("aircraft_id", aircraftId);
    if (pageParam) query = query.or(`completed_at.lt."${pageParam.completedAt}",and(completed_at.eq."${pageParam.completedAt}",id.lt.${pageParam.id})`);
    const { data, error } = await query
      .order("completed_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(LOGBOOK_PAGE_SIZE + 1);
    if (error) throw error;
    const rows = (data ?? []).slice(0, LOGBOOK_PAGE_SIZE).map(({ settled_minutes, settled_net, ...row }) => ({
      ...row,
      settlement: { minutes: settled_minutes ?? null, net: settled_net ?? null } as Json,
    }));
    const last = rows[rows.length - 1];
    return { rows, next: (data?.length ?? 0) > LOGBOOK_PAGE_SIZE && last?.completed_at ? { completedAt: last.completed_at, id: last.id } : null };
  },
  getNextPageParam: (lastPage) => lastPage.next,
});

export type LogbookAircraft = { aircraft_id: string; registration: string | null; manufacturer: string | null; model: string | null; flights: number };

/** Aircraft filter options and exact counts, aggregated in SQL (logbook_aircraft_summary, docs/sql/0112). */
export const logbookSummaryQuery = (companyId: string) => queryOptions({
  queryKey: ["flight-logbook", companyId, "summary"],
  staleTime: 10 * 60_000,
  queryFn: async () => {
    const { data, error } = await supabase.rpc("logbook_aircraft_summary" as never, { p_company: companyId } as never);
    if (error) throw error;
    return ((data ?? []) as LogbookAircraft[]).map(a => ({ ...a, flights: Number(a.flights) }));
  },
});
