// CR-85 — Worker side of Real-weather ops. Runs inside the ACARS PIREP request, BEFORE acars_pirep:
//   1. acars_weather_target(key)            (publishable client, key checked in SQL) -> flight + airport the aircraft stands at
//   2. METAR of the nearest station           (aviationweather.gov, edge cache per airport for 10 min: ~1 upstream call per airport)
//   3. weather_ops_stage(...)                (service role ONLY: players can never write METAR data)
// Everything is best effort with a hard time budget: a failure here never delays or blocks the PIREP.
import type { SupabaseClient } from "@supabase/supabase-js";
import { metarQueryUrl, pickStationReports, type MetarObs } from "./metar";

type CacheLike = { match(r: Request): Promise<Response | undefined>; put(r: Request, res: Response): Promise<void> };
const edgeCache = (): CacheLike | null => (typeof caches !== "undefined" ? ((caches as unknown as { default?: CacheLike }).default ?? null) : null);
const USER_AGENT = "SmoothSky/1.0 (https://smoothsky.net)";
const CACHE_SECONDS = 600;
const BUDGET_MS = 3500;

export type WeatherEvidence = { v?: number; sim?: string; touchdown_at?: number; samples?: (number | null)[][] };
type Target = { flight_id: string; icao: string; lat: number; lon: number; station_max_nm?: number; state?: string | null };

async function metarsFor(t: Target): Promise<MetarObs[]> {
  const maxNm = Math.min(50, Math.max(5, Number(t.station_max_nm ?? 20)));
  const bucket = Math.floor(Date.now() / (CACHE_SECONDS * 1000));
  const cacheKey = new Request(`https://smoothsky.net/__metar/${t.icao}?b=${bucket}`);
  const cache = edgeCache();
  if (cache) {
    const hit = await cache.match(cacheKey).catch(() => undefined);
    if (hit) return (await hit.json().catch(() => [])) as MetarObs[];
  }
  const res = await fetch(metarQueryUrl(t.lat, t.lon, maxNm), {
    headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
    signal: AbortSignal.timeout(2500),
  });
  // 204 = no reports in the box (normal for remote strips): cached as an empty list too
  const rows: unknown = res.status === 204 ? [] : res.ok ? await res.json().catch(() => []) : null;
  if (rows === null) throw new Error(`aviationweather ${res.status}`);
  const obs = pickStationReports(rows, t.icao, t.lat, t.lon, maxNm);
  if (cache) {
    await cache.put(cacheKey, new Response(JSON.stringify(obs), {
      headers: { "content-type": "application/json", "cache-control": `public, max-age=${CACHE_SECONDS}` },
    })).catch(() => undefined);
  }
  return obs;
}

async function stage(db: SupabaseClient, key: string, wx: WeatherEvidence | undefined): Promise<string> {
  const { data, error } = await db.rpc("acars_weather_target" as never, { p_key: key } as never);
  if (error || !data) return "NO_TARGET";
  const t = data as Target;
  if (t.state === "FINAL") return "FINAL";
  const metars = await metarsFor(t).catch(() => [] as MetarObs[]);
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const r = await supabaseAdmin.rpc("weather_ops_stage" as never, {
    p_flight: t.flight_id, p_airport: t.icao, p_metars: metars, p_sim: wx ?? null,
  } as never);
  if (r.error) throw new Error(r.error.message);
  return String(r.data ?? "");
}

/** Never throws, never takes longer than BUDGET_MS. */
export async function prepareWeatherOps(db: SupabaseClient, key: string, wx: WeatherEvidence | undefined): Promise<string> {
  try {
    return await Promise.race([
      stage(db, key, wx),
      new Promise<string>((resolve) => setTimeout(() => resolve("TIMEOUT"), BUDGET_MS)),
    ]);
  } catch (e) {
    console.warn("[weather-ops] staging skipped:", e instanceof Error ? e.message : e);
    return "ERROR";
  }
}
