import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Database } from "@/integrations/supabase/types";

export const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
};
export const preflight = () => new Response(null, { status: 204, headers: cors });
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: cors });

export const positionSchema = z.object({
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  altitude_ft: z.number().min(-2000).max(60000),
  ground_speed_kt: z.number().min(0).max(1200),
  heading: z.number().min(0).max(360),
  fuel_gal: z.number().min(0).max(100000),
  phase: z.enum(["PREFLIGHT", "TAXI", "TAKEOFF", "CLIMB", "CRUISE", "DESCENT", "APPROACH", "LANDING", "TAXI_IN", "PARKED"]),
  // CR-63: ACARS 1.3.3+ marks reports sent while the simulator is paused; 1.4.0 adds pause_kind for the long-haul TOD hold.
  paused: z.boolean().optional(),
  pause_kind: z.enum(["PAUSE", "TOD"]).optional(),
});
export const pirepSchema = z.object({
  fuel_used_gal: z.number().min(0).max(100000),
  landing_rate_fpm: z.number().min(-5000).max(1000).optional(),
  flight_time_hours: z.number().min(0).max(30),
  // CR-85 (ACARS 1.6.0+): approach samples for Real-weather ops. Malformed evidence is dropped, never fails the PIREP.
  wx: z.object({
    v: z.number().optional(),
    sim: z.string().max(12).optional(),
    touchdown_at: z.number().optional(),
    samples: z.array(z.array(z.number().nullable()).min(6).max(9)).max(60),
  }).optional().catch(undefined),
});

type Rpc = "acars_connect" | "acars_position" | "acars_pirep";

/** Verifies the Bearer pilot key inside SQL and calls the ACARS function with the publishable client. */
export async function acarsCall(request: Request, fn: Rpc, schema?: z.ZodTypeAny) {
  const key = request.headers.get("authorization")?.match(/^Bearer\s+(ssk_[a-f0-9]{64})$/)?.[1];
  if (!key) return json({ error: "Missing or malformed Authorization: Bearer <acars_api_key>" }, 401);
  let payload: unknown = {};
  if (schema) {
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return json({ error: "Invalid payload", issues: parsed.error.flatten() }, 400);
    payload = parsed.data;
  }
  const url = process.env["SUPABASE_URL"]!;
  const anon = process.env["SUPABASE_PUBLISHABLE_KEY"]!;
  const db = createClient<Database>(url, anon, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: (input, init) => {
        const h = new Headers(init?.headers);
        if (anon.startsWith("sb_") && h.get("Authorization") === `Bearer ${anon}`) h.delete("Authorization");
        h.set("apikey", anon);
        return fetch(input, { ...init, headers: h });
      },
    },
  });
  if (fn === "acars_pirep") {
    // CR-85: stage METAR + approach samples first (best effort, time-boxed), then send the PIREP without the samples.
    const { wx, ...rest } = payload as { wx?: import("./weather-ops.server").WeatherEvidence };
    payload = rest;
    const { prepareWeatherOps } = await import("./weather-ops.server");
    await prepareWeatherOps(db as never, key, wx);
  }
  const args = fn === "acars_connect" ? { p_key: key } : { p_key: key, p: payload as never };
  const { data, error } = await db.rpc(fn, args as never);
  if (error) {
    const status = error.code === "28000" ? 401 : error.code === "P0002" ? 404 : error.code === "P0409" ? 409 : error.code === "P0429" ? 429 : 422;
    let recovery: Record<string, unknown> = {};
    if (error.code === "P0422" && error.message.includes("Resume fuel mismatch")) {
      try {
        const detail: unknown = JSON.parse(error.details);
        if (detail && typeof detail === "object" && !Array.isArray(detail)) {
          const fields = detail as Record<string, unknown>;
          for (const name of ["expected_fuel_gal", "max_fuel_gal"]) {
            if (typeof fields[name] === "number" && Number.isFinite(fields[name])) recovery[name] = fields[name];
          }
          if (typeof fields["resume_until"] === "string") recovery["resume_until"] = fields["resume_until"];
        }
      } catch { /* Other validation errors carry no recovery fields. */ }
    }
    return json({ error: error.message, code: error.code, ...recovery }, status);
  }
  if (fn === "acars_connect") {
    const f = (data as { flight?: Record<string, unknown> | null })?.flight;
    if (f) {
      return json({ ...(data as object), ...f, id: f["flight_id"], callsign: f["flight_number"], origin: f["origin_icao"], destination: f["destination_icao"], aircraft: f["aircraft_type"], pax: f["passengers"] });
    }
  }
  return json(data);
}
