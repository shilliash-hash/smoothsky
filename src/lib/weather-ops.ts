// CR-85 — Real-weather ops in the Flight Debrief. One PK read (get_flight_weather_ops) when the dialog opens; a settled flight's
// weather fact never changes, so it is cached forever (no refetch, no polling). Pure helpers below are unit-tested.
import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

export type WeatherMatch = "MATCH" | "MISMATCH" | "DRIFT_MISMATCH" | "NO_TRACK" | "NO_SIM_DATA" | "NO_METAR";
export type WeatherOps = {
  match: WeatherMatch;
  level: number;
  conditions: string[];
  airport: string;
  station: string | null;
  station_nm: number | null;
  metar: { raw?: string; obs_at?: string; wdir?: number; vfrom?: number; vto?: number; wspd?: number; wgst?: number; vis_m?: number; ceil_ft?: number; wx?: string; temp_c?: number } | null;
  flight_cat: string | null;
  touchdown_at: string | null;
  final_track: number | null;
  xwind_kt: number | null;
  headwind_kt: number | null;
  sim_wdir: number | null;
  sim_wspd: number | null;
  sim_vis_m: number | null;
  drift_err_kt: number | null;
  rep_mult: number;
  punct_exempt: boolean;
  dir_checked?: boolean | null;       // CR-85c: was the wind direction compared (light wind: not)
  unverified?: string[];              // CR-85c: conditions in the METAR the simulator could not confirm (not credited)
  punct_tol?: number;                 // CR-85a: block multiplier for punctuality (1 = none), only returned after 0180
  bonus_sc: number;
  bonus_note: string | null;
  is_record: boolean;
  samples: [number, number, number | null, number | null][];   // [seconds to touchdown, AGL ft, wind dir, wind kt]
  sim: string | null;
};

export function flightWeatherOpsQuery(flightId: string) {
  return queryOptions({
    queryKey: ["weather-ops", flightId],
    staleTime: Infinity,
    gcTime: 30 * 60_000,
    refetchOnWindowFocus: false,
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("get_flight_weather_ops" as never, { p_flight: flightId } as never);
      if (error) return null;            // optional section; never blocks the debrief (also before 0179 is installed)
      return (data ?? null) as WeatherOps | null;
    },
  });
}

export const conditionLabel: Record<string, string> = {
  CROSSWIND: "Crosswind", GUSTS: "Gusts", IMC: "IMC", WINTER: "Snow / freezing", TS: "Thunderstorm",
};
export const matchLabel: Record<WeatherMatch, string> = {
  MATCH: "MATCH",
  MISMATCH: "No match: simulator wind differed from the METAR",
  DRIFT_MISMATCH: "No match: the aircraft's drift did not fit the reported wind",
  NO_TRACK: "Not rated: too few approach samples",
  NO_SIM_DATA: "Not rated: update ACARS to 1.6.0 to compare your simulator wind",
  NO_METAR: "No METAR for this landing",
};
export const bonusNoteLabel: Record<string, string> = {
  REVIEW_FLAGS: "no bonus: flight is flagged for PIREP review", HARD_LANDING: "no bonus after a hard landing",
  SHORT: "no bonus on very short hops", DAILY_CAP: "daily bonus limit reached", NO_REVENUE: "no bonus without revenue",
};

export type ChartModel = {
  width: number; height: number; pad: { l: number; r: number; t: number; b: number };
  maxKt: number; minT: number;
  x: (t: number) => number; y: (kt: number) => number;
  simPath: string | null;
  metarY: number | null; bandTop: number | null; bandBottom: number | null; gustY: number | null;
  ticksKt: number[]; ticksT: number[];
  points: { t: number; kt: number; dir: number | null; agl: number; x: number; y: number }[];
};

/** Geometry of the "METAR vs simulator" wind chart: X = seconds before touchdown, Y = wind speed (one axis, kt). */
export function chartModel(w: WeatherOps, width = 520, height = 200, tolKt = 10): ChartModel {
  const pad = { l: 36, r: 84, t: 12, b: 26 };
  const pts = w.samples.filter((s) => typeof s[3] === "number" && s[0] <= 0) as [number, number, number | null, number][];
  const minT = Math.min(-60, ...pts.map((p) => p[0]));
  const mspd = typeof w.metar?.wspd === "number" ? w.metar.wspd : null;
  const mgst = typeof w.metar?.wgst === "number" ? w.metar.wgst : null;
  const top = Math.max(10, ...pts.map((p) => p[3]), (mgst ?? mspd ?? 0) + tolKt);
  const maxKt = Math.ceil(top / 5) * 5;
  const x = (t: number) => pad.l + ((t - minT) / (0 - minT)) * (width - pad.l - pad.r);
  const y = (kt: number) => pad.t + (1 - kt / maxKt) * (height - pad.t - pad.b);
  const points = pts.map((p) => ({ t: p[0], kt: p[3], dir: p[2], agl: p[1], x: x(p[0]), y: y(p[3]) }));
  const simPath = points.length > 1 ? points.map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ") : null;
  const step = maxKt <= 20 ? 5 : maxKt <= 50 ? 10 : 20;
  const ticksKt: number[] = [];
  for (let k = 0; k <= maxKt; k += step) ticksKt.push(k);
  const span = -minT;
  const tStep = span <= 120 ? 30 : span <= 300 ? 60 : 120;
  const ticksT: number[] = [];
  for (let t = 0; t >= minT; t -= tStep) ticksT.push(t);
  return {
    width, height, pad, maxKt, minT, x, y, simPath,
    metarY: mspd === null ? null : y(mspd),
    bandTop: mspd === null ? null : y(Math.min(maxKt, Math.max(mgst ?? mspd, mspd * 1.3) + tolKt)),
    bandBottom: mspd === null ? null : y(Math.max(0, mspd - tolKt)),
    gustY: mgst === null ? null : y(mgst),
    ticksKt, ticksT, points,
  };
}

/** Nearest sample to a pointer X (for the crosshair tooltip). */
export function nearestPoint(m: ChartModel, px: number) {
  let best: ChartModel["points"][number] | null = null;
  for (const p of m.points) if (!best || Math.abs(p.x - px) < Math.abs(best.x - px)) best = p;
  return best;
}

export const fmtDir = (d: number | null | undefined) => (typeof d === "number" ? `${String(Math.round(d) % 360).padStart(3, "0")}°` : "VRB");

const angDiff = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

/** CR-85c: a concrete, human reason for a "no match" (numbers in the same units the player sees). */
export function mismatchReason(w: WeatherOps, tolKt = 10, tolDeg = 30): string | null {
  const m = w.metar;
  if (w.match !== "MISMATCH" || !m || typeof m.wspd !== "number" || w.sim_wspd === null) return null;
  const top = Math.max(m.wgst ?? m.wspd, m.wspd * 1.3) + tolKt;
  if (w.sim_wspd < m.wspd - tolKt) return `Your simulator wind (${w.sim_wspd} kt) was more than ${tolKt} kt below the METAR (${m.wspd} kt).`;
  if (w.sim_wspd > top) return `Your simulator wind (${w.sim_wspd} kt) was far above the METAR (${m.wspd} kt${m.wgst ? `, gusts ${m.wgst}` : ""}).`;
  if (typeof m.wdir === "number" && w.sim_wdir !== null) {
    const sector = typeof m.vfrom === "number" && typeof m.vto === "number" ? `, variable ${fmtDir(m.vfrom)}–${fmtDir(m.vto)}` : "";
    return `Wind direction differs by ${Math.round(angDiff(w.sim_wdir, m.wdir))}° (limit ${tolDeg}°): METAR ${fmtDir(m.wdir)}${sector}, simulator ${fmtDir(w.sim_wdir)}.`;
  }
  return null;
}
