import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { AirportTraffic } from "./airport-traffic";

export const getAirportTraffic = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator(z.object({ icao: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{2,6}$/) }))
  .handler(async ({ data, context }) => {
    const { data: result, error } = await context.supabase.rpc("airport_traffic_summary", { p_icao: data.icao, p_days: 30 });
    if (error) throw new Error(error.message);
    return result as unknown as AirportTraffic;
  });
