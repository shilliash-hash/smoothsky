import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { DISPATCH_ACTIVE_STATUSES } from "./dispatch-gate";

/** A bounded RLS read: no obligations, fleet, airport pools, route quotes or telemetry. */
export const getDispatchActiveFlight = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase.from("flights")
      .select("id,flight_number,origin_icao,destination_icao,status,execution_source,divert_state,aircraft:fleet_aircraft!flights_aircraft_id_fkey(registration)")
      .eq("operator_id", context.userId)
      .in("status", [...DISPATCH_ACTIVE_STATUSES])
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data;
  });