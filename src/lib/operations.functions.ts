import { routeWaypointsSchema } from "@/lib/route-waypoints";
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import { flightNumberSchema } from "./flight-number";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { OPERATION_FLIGHT_COLUMNS, RADAR_AIRPORT_COLUMNS, RADAR_POOL_COLUMNS } from "./airport-projections";
import type { VacationStatus } from "./vacation";

async function airportContext(db: SupabaseClient<Database>, codes: string[]) {
  const chunks: string[][] = [];
  for (let offset = 0; offset < codes.length; offset += 200) chunks.push(codes.slice(offset, offset + 200));
  const results = await Promise.all(chunks.map(async batch => {
    const [airports, metrics, pools] = await Promise.all([
      db.from("airports").select(RADAR_AIRPORT_COLUMNS).in("icao", batch),
      db.rpc("radar_airport_metrics", { p_icaos: batch }),
      db.from("airport_passenger_pools").select(RADAR_POOL_COLUMNS).in("airport_icao", batch),
    ]);
    for (const result of [airports, metrics, pools]) if (result.error) throw result.error;
    return { airports: airports.data ?? [], metrics: metrics.data ?? [], pools: pools.data ?? [] };
  }));
  return { airports: results.flatMap(r => r.airports), metrics: results.flatMap(r => r.metrics), pools: results.flatMap(r => r.pools) };
}

export const getRadarAirports = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ codes: z.array(z.string().min(1).max(16)).max(200) }))
  .handler(({ data, context }) => airportContext(context.supabase, [...new Set(data.codes)]));
export const getOperations = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const db = context.supabase;
    const sync = await db.rpc("process_due_obligations");
    if (sync.error) throw new Error(sync.error.message);
    const settled = await db.rpc("settle_due_test_flights");
    if (settled.error) throw new Error(settled.error.message);
    // One read of the caller's own companies (RLS: airline + hidden personal hangar); the airline is the non-personal one.
    const { data: ownedCompanies, error: ce } = await db.from("companies").select("*");
    if (ce) throw ce;
    const company = (ownedCompanies ?? []).find((x) => !x.is_personal) ?? null;
    // Explicit owner filters: RLS alone is a per-row filter, not an index condition, so an unfiltered
    // ORDER BY … LIMIT scans the whole flights table / walks the whole ledger (scalability audit 2026-12-11, K1).
    const NONE = "00000000-0000-0000-0000-000000000000";
    // CR-97: a private aircraft is flown from Crew ops, so Dispatch only sees the business when there is one.
    const companyIds = company ? [company.id] : (ownedCompanies ?? []).map((x) => x.id);
    if (!companyIds.length) companyIds.push(NONE);
    const ledgerCompany: string = company?.id ?? companyIds[0] ?? NONE;
    const [r, f, l, t, n, bases] = await Promise.all([
      db.from("economy_config").select("*"),
      db.from("flights").select(OPERATION_FLIGHT_COLUMNS).in("company_id", companyIds).order("created_at", { ascending: false }).limit(20),
      db.from("fleet_aircraft").select("*, type:aircraft_types(*)").in("company_id", companyIds).is("returned_at", null),
      db.from("company_ledger").select("balance_after").eq("company_id", ledgerCompany).order("id", { ascending: false }).limit(1),
      db.rpc("next_flight_number"),
      db.from("company_fobs").select("*").is("closed_at", null),
    ]);
    for (const result of [r, f, l, t, n, bases]) if (result.error) throw result.error;
    const needed = new Set<string>();
    for (const x of f.data ?? []) if (x.status === "DISPATCHED" || x.status === "EN_ROUTE" || x.status === "DIVERTED") { needed.add(x.origin_icao); needed.add(x.destination_icao); }
    for (const x of l.data ?? []) needed.add(x.location_icao);
    for (const x of bases.data ?? []) needed.add(x.airport_icao);
    if (company?.home_base_icao) needed.add(company.home_base_icao);
    const { airports, metrics, pools } = await airportContext(db, [...needed]);
    return {
      nextFlightNumber: n.data,
      bases: bases.data ?? [],
      company,
      airports,
      rules: Object.fromEntries((r.data ?? []).map((x) => [x.key, x.value])),
      pools,
      metrics,
      flights: f.data ?? [],
      fleet: l.data ?? [],
      balance: Number(t.data?.[0]?.balance_after ?? 0),
      serverTime: Date.now(),
    };
  });
export const flightAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    z.object({
      action: z.enum(["quote", "dispatch", "start", "settle", "cancel", "divert"]),
      aircraft: z.string().uuid().optional(),
      destination: z.string().optional(),
      flightNumber: flightNumberSchema.optional(),
      flight: z.string().uuid().optional(),
      cargoKg: z.number().int().min(0).max(100000).optional(),
      passengers: z.number().int().min(0).max(1000).optional(),
      allCargo: z.boolean().optional(),
      mission: z.string().uuid().optional(),
      simulation: z.boolean().optional(),
      targetFuelGal: z.number().min(0).max(1000000).optional(),
      routeWaypoints: routeWaypointsSchema.optional(),
    }),
  )
  .handler(async ({ data, context }) => {
    const db = context.supabase;
    if (data.action === "quote" || data.action === "dispatch") {
      const status = await db.rpc("get_vacation_status" as never);
      if (status.error) throw new Error(status.error.message);
      if ((status.data as VacationStatus | null)?.active) {
        throw new Error("Company is on vacation — end vacation early to plan or dispatch flights.");
      }
    }
    const sync = await db.rpc("process_due_obligations");
    if (sync.error) throw new Error(sync.error.message);
    if (data.action === "quote" || data.action === "dispatch") {
      if (!data.aircraft || !data.destination) throw new Error("Aircraft and destination required");
      const { data: result, error } = await db.rpc(
        data.action === "quote" ? "flight_quote_loaded" : "dispatch_flight_loaded",
        {
          p_aircraft: data.aircraft,
          p_destination: data.destination,
          p_cargo_kg: data.cargoKg ?? 0,
          p_all_cargo: data.allCargo ?? false,
          p_mission: data.mission ?? null,
          p_target_fuel_gal: data.targetFuelGal ?? null,
          p_passengers: data.passengers ?? null,
          ...(data.action === "dispatch" ? { p_flight_number: data.flightNumber ?? "" } : {}),
        } as never,
      );
      if (error) throw new Error(error.message);
      if (data.action === "dispatch" && data.simulation === false && typeof result === "string") {
        const mark = await db.rpc("mark_flight_acars" as never, { p_flight: result } as never);
        if (mark.error) throw new Error(mark.error.message);
      }
      if (data.action === "dispatch" && data.routeWaypoints && typeof result === "string") {
        // Visual-only route; a failure here must not undo a successful dispatch.
        await db.rpc("set_flight_route", { p_flight: result, p_waypoints: data.routeWaypoints as never });
      }
      return result;
    }
    if (!data.flight) throw new Error("Flight required");
    if (data.action === "divert") {
      if (!data.destination) throw new Error("Alternate airport required");
      const result = await db.rpc("test_divert", { p_flight: data.flight, p_airport: data.destination });
      if (result.error) throw new Error(result.error.message);
      return result.data;
    }
    const { data: result, error } = await db.rpc(
      data.action === "start"
        ? "start_test_flight"
        : data.action === "cancel"
          ? "cancel_test_flight"
          : "settle_flight",
      { p_flight: data.flight },
    );
    if (error) throw new Error(error.message);
    return result;
  });

export const divertAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ flight: z.string().uuid(), action: z.enum(["quote", "continue", "abandon"]), targetFuelGal: z.number().finite().min(0).max(1000000).optional() }))
  .handler(async ({ data, context }) => {
    const sync = await context.supabase.rpc("process_due_obligations");
    if (sync.error) throw new Error(sync.error.message);
    const result = await context.supabase.rpc("divert_action", { p_flight: data.flight, p_action: data.action, ...(data.targetFuelGal !== undefined ? { p_target_fuel_gal: data.targetFuelGal } : {}) });
    if (result.error) throw new Error(result.error.message);
    return result.data;
  });
