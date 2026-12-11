import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { ACTIVE_OPERATION_STATUSES } from "./dashboard-operations";

export const companyQuery = queryOptions({
  queryKey: ["company"],
  queryFn: async () => {
    const { data, error } = await supabase
      .from("companies")
      .select("*, home_base:airports!companies_home_base_icao_fkey(*)")
      .eq("is_personal", false)
      .maybeSingle();
    if (error) throw error;
    return data;
  },
});

export const ledgerQuery = (companyId: string) =>
  queryOptions({
    queryKey: ["ledger", companyId],
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("company_ledger")
        .select("balance_after")
        .eq("company_id", companyId)
        .order("id", { ascending: false })
        .limit(1);
      if (error) throw error;
      return data;
    },
  });


export type TransactionHistoryRow = Database["public"]["Functions"]["transaction_history_numbered"]["Returns"][number];
export const TRANSACTION_PAGE_SIZE = 20;

/** Keyset pages by ledger id (transaction_history_page, docs/sql/0112); no hidden 100-row cap. */
export const transactionHistoryQuery = (companyId: string, aircraftId: string | null) =>
  infiniteQueryOptions({
    queryKey: ["transaction-history", companyId, aircraftId],
    initialPageParam: null as number | null,
    // Dashboard arrival sync invalidates this key; no need to refetch on every mount.
    staleTime: 5 * 60_000,
    queryFn: async ({ pageParam }) => {
      const { data, error } = await supabase.rpc("transaction_history_page" as never, {
        p_company: companyId,
        p_limit: TRANSACTION_PAGE_SIZE + 1,
        ...(aircraftId ? { p_aircraft: aircraftId } : {}),
        ...(pageParam !== null ? { p_before_id: pageParam } : {}),
      } as never);
      if (error) throw error;
      const rows = ((data ?? []) as TransactionHistoryRow[]);
      const page = rows.slice(0, TRANSACTION_PAGE_SIZE);
      return { rows: page, next: rows.length > TRANSACTION_PAGE_SIZE ? page[page.length - 1]?.id ?? null : null };
    },
    getNextPageParam: (lastPage) => lastPage.next,
  });

/**
 * One keyset page of the ledger (transaction_history_page, docs/sql/0113): the Dashboard preview reads a few rows,
 * the history modal walks pages of TRANSACTION_MODAL_PAGE_SIZE with a cursor stack (no offset, no polling).
 * Key stays under ["transaction-history", companyId] so the arrival sync invalidation still covers it.
 */
export const TRANSACTION_PREVIEW_SIZE = 8;
export const TRANSACTION_MODAL_PAGE_SIZE = 25;
export const transactionPageQuery = (companyId: string, aircraftId: string | null, beforeId: number | null, limit: number) =>
  queryOptions({
    queryKey: ["transaction-history", companyId, aircraftId, "page", limit, beforeId],
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("transaction_history_page" as never, {
        p_company: companyId,
        p_limit: limit + 1,
        ...(aircraftId ? { p_aircraft: aircraftId } : {}),
        ...(beforeId !== null ? { p_before_id: beforeId } : {}),
      } as never);
      if (error) throw error;
      const rows = ((data ?? []) as TransactionHistoryRow[]);
      const page = rows.slice(0, limit);
      return { rows: page, next: rows.length > limit ? page[page.length - 1]?.id ?? null : null };
    },
  });

export const ledgerAircraftQuery = (companyId: string) =>
  queryOptions({
    queryKey: ["ledger-aircraft", companyId],
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from("fleet_aircraft")
        .select("id, registration, returned_at").eq("company_id", companyId).order("registration");
      if (error) throw error;
      return data;
    },
  });

export const fleetQuery = (companyId: string) =>
  queryOptions({
    queryKey: ["fleet", companyId],
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("fleet_aircraft")
        .select("*, type:aircraft_types(*)")
        .eq("company_id", companyId)
        .is("returned_at", null)
        .order("leased_at");
      if (error) throw error;
      return data;
    },
  });

export const aircraftTypesQuery = queryOptions({
  queryKey: ["aircraft_types"],
  staleTime: 60 * 60_000,
  queryFn: async () => {
    const { data, error } = await supabase.from("aircraft_types").select("*").order("tier");
    if (error) throw error;
    return data;
  },
});

// Read-only board: active rows are not truncated by the recent-history limit.
export const operationalBoardQuery = (companyId: string) => queryOptions({
  queryKey: ["operational-board", companyId],
  staleTime: 20_000,
  // Active flights need timely status; an idle board only checks once a minute.
  refetchInterval: (q) => (q.state.data?.active.length ? 30_000 : false),
  queryFn: async () => {
    const projection = "id, company_id, flight_number, aircraft_id, origin_icao, destination_icao, status, pilot_mode, passengers, estimated_minutes, created_at, completed_at, divert_state, aircraft:fleet_aircraft(registration)" as const;
    const [active, recent] = await Promise.all([
      supabase.from("flights").select(projection).eq("company_id", companyId).in("status", ACTIVE_OPERATION_STATUSES).order("created_at", { ascending: false }),
      supabase.from("flights").select(projection).eq("company_id", companyId).in("status", ["COMPLETED", "CANCELLED"]).order("completed_at", { ascending: false, nullsFirst: false }).order("created_at", { ascending: false }).limit(8),
    ]);
    if (active.error) throw active.error;
    if (recent.error) throw recent.error;
    return { active: active.data, recent: recent.data };
  },
});

export const economyQuery = queryOptions({queryKey:["economy"],staleTime:15*60_000,refetchInterval:false,queryFn:async()=>{const {data,error}=await supabase.from("economy_config").select("*");if(error)throw error;return Object.fromEntries(data.map(r=>[r.key,r.value]));}});
