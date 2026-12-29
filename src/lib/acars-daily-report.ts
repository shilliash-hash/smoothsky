import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { formatVolume, formatWeight, type UnitPreferences } from "@/lib/unit-preferences";

/**
 * CR-120 · Dashboard ACARS printer. One read (acars_daily_report, docs/sql/0214) per airline, browser and UTC day: the reply is kept in
 * localStorage, so a page reload or a second visit costs nothing. "Torn off" is stored there too, by report date; the database is never
 * written. Not in dashboardRefreshKeys on purpose: yesterday does not change when the player lands today.
 */
export type AcarsDailyAirport = {
  icao: string; home: boolean;
  traffic: { code: string; name: string | null; arr: number; dep: number }[];
  /** Airlines beyond the first five, summed. */
  more: number; more_arr: number; more_dep: number;
  relay: { code: string; kind: "handoff" | "final"; kg: number }[];
  uplift: { code: string; pool: string; qty: number }[];
  /** CR-128 (docs/sql/0219); missing or null when nothing connected through this hub that day. */
  connections?: AcarsDailyConnections | null;
};
export type AcarsDailyConnections = {
  arrived: number; own: number; missed: number; satisfaction: number; before: number;
  took: { name: string; to: string; pax: number; ally: boolean }[];
};
export type AcarsDailyReport = { day: string; own_flights: number; airports: AcarsDailyAirport[] };
/** `asked`: the UTC day this browser asked for, `read`: date of the last report torn off. */
type Saved = { asked?: string; report?: AcarsDailyReport; read?: string };

const storageKey = (companyId: string) => `ss:acars-daily:v1:${companyId}`;

function load(companyId: string): Saved {
  try {
    const v = JSON.parse(localStorage.getItem(storageKey(companyId)) ?? "{}") as Saved | null;
    return v && typeof v === "object" ? v : {};
  } catch { return {}; }
}
function save(companyId: string, patch: Saved) {
  try { localStorage.setItem(storageKey(companyId), JSON.stringify({ ...load(companyId), ...patch })); } catch { /* storage blocked */ }
}

/** The day the printer reports on: yesterday in UTC. */
export const previousUtcDay = (now = new Date()) => new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);

export const readReportDay = (companyId: string) => load(companyId).read ?? null;
export const markReportRead = (companyId: string, day: string) => save(companyId, { read: day });

export const acarsDailyReportQuery = (companyId: string, day: string) =>
  queryOptions({
    queryKey: ["acars-daily", companyId, day],
    enabled: !!companyId,
    queryFn: async () => {
      const saved = load(companyId);
      if (saved.asked === day && Array.isArray(saved.report?.airports)) return saved.report;
      const { data, error } = await supabase.rpc("acars_daily_report" as never, { p_company: companyId } as never);
      if (error) {
        // Before docs/sql/0214 runs the printer simply stays idle.
        if (error.code === "PGRST202" || error.code === "42883") return null;
        throw new Error(error.message);
      }
      const report = data as unknown as AcarsDailyReport;
      save(companyId, { asked: day, report });
      return report;
    },
    staleTime: Infinity,
    refetchInterval: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

export const hasRivalTraffic = (r: AcarsDailyReport) => r.airports.some((a) => a.traffic.length > 0);
/** Nothing flown by anyone: the printer stays silent. */
export const isPrintable = (r: AcarsDailyReport | null | undefined): r is AcarsDailyReport =>
  !!r && (r.own_flights > 0 || hasRivalTraffic(r) || r.airports.some((a) => !!a.connections));

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
export const reportDate = (day: string) => `${day.slice(8, 10)} ${MONTHS[Number(day.slice(5, 7)) - 1] ?? ""} ${day.slice(0, 4)}`;

/** Telex width in characters; every line fits, so the paper never wraps or scrolls sideways. */
export const TELEX_WIDTH = 36;
const row = (left: string, right: string) => `${left.slice(0, TELEX_WIDTH - right.length - 1).padEnd(TELEX_WIDTH - right.length)}${right}`;
const movements = (arr: number, dep: number) => `${String(arr).padStart(2)} ARR ${String(dep).padStart(2)} DEP`;

function airportLines(a: AcarsDailyAirport, units: UnitPreferences): string[] {
  const out = [`${a.icao}  ${a.home ? "HOME BASE" : "SATELLITE"}`];
  if (a.traffic.length === 0) return [...out, " NO OTHER TRAFFIC"];
  for (const t of a.traffic) out.push(row(t.name ? ` ${t.code} ${t.name.toUpperCase()}` : ` ${t.code}`, movements(t.arr, t.dep)));
  if (a.more > 0) out.push(row(` OTHER (${a.more})`, movements(a.more_arr, a.more_dep)));
  for (const r of a.relay) out.push(row(` ${r.kind === "final" ? "RELAY DELIVERED" : "RELAY HANDOFF"} ${r.code}`, formatWeight(r.kg, units.weight).toUpperCase()));
  for (const u of a.uplift) {
    const cargo = u.pool === "CARGO" || u.pool === "FREIGHTER";
    out.push(row(` UPLIFT ${u.code} ${u.pool.toUpperCase()}`, (cargo ? formatWeight(u.qty, units.weight) : formatVolume(u.qty, units.volume)).toUpperCase()));
  }
  return out;
}

/** CR-128: passengers who changed planes at this hub, and who carried them. */
function connectionLines(a: AcarsDailyAirport): string[] {
  const c = a.connections;
  if (!c) return [];
  const count = (n: number) => `${n} PAX`;
  const change = Math.round(c.satisfaction) - Math.round(c.before);
  const out = [`${a.icao}  CONNECTIONS`, row(" ARRIVED FOR TRANSFER", count(c.arrived)), row(" YOUR FLIGHTS", count(c.own))];
  for (const t of c.took) out.push(row(` ${t.name.toUpperCase()}`, t.ally ? "ALLIANCE" : ""), row(`  TOOK YOUR PAX TO ${t.to}`, count(t.pax)));
  if (c.missed > 0) out.push(row(" MISSED, TIME RAN OUT", count(c.missed)));
  return [...out, row(" HUB SATISFACTION", `${Math.round(c.satisfaction)}${change ? ` ${change > 0 ? "UP" : "DOWN"} ${Math.abs(change)}` : ""}`), ""].map((l) => l.trimEnd());
}

/** Body of the printout. Without rival traffic it is one dry line about the player's own flying. */
export function telexLines(r: AcarsDailyReport, units: UnitPreferences): string[] {
  const own = `OWN TRAFFIC: ${r.own_flights} FLIGHT${r.own_flights === 1 ? "" : "S"}`;
  const connections = r.airports.flatMap(connectionLines);
  if (!hasRivalTraffic(r)) return [...connections, own];
  return [...r.airports.flatMap((a) => [...airportLines(a, units), ""]), ...connections, own];
}
