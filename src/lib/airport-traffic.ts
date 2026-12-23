// CR-44 — Traffic section of the Airport panel. One tiny RPC (≤ ~25 rows in one jsonb), loaded only when the section is expanded.
import { queryOptions } from "@tanstack/react-query";
import { getAirportTraffic } from "./airport-traffic.functions";

export type AirportTraffic = {
  icao: string; days: number; total: number;
  operators: { name: string; code: string | null; flights: number }[]; operators_distinct: number; operators_other: number;
  types: { manufacturer: string; model: string; flights: number }[]; types_distinct: number; types_other: number;
  fbos: { name: string; code: string | null; base_type: "MAIN" | "SATELLITE"; fuel: boolean; maintenance: boolean; warehouse?: boolean }[];
};
export const airportTrafficQuery = (icao: string, enabled: boolean) => queryOptions({
  queryKey: ["airport-traffic", icao.toUpperCase()], enabled,
  staleTime: 15 * 60_000, gcTime: 30 * 60_000, retry: false, refetchInterval: false, refetchOnWindowFocus: false, refetchOnReconnect: false,
  queryFn: () => getAirportTraffic({ data: { icao } }),
});
/** Donut/legend rows: top entries + "Other" (shares are of all counted flights; never negative). */
export function shareRows<T extends { flights: number }>(top: T[], other: number, total: number) {
  const rows = top.map(r => ({ ...r, pct: total > 0 ? Math.round((r.flights / total) * 100) : 0 }));
  return other > 0 ? [...rows, { name: "Other", flights: other, pct: total > 0 ? Math.max(0, Math.round((other / total) * 100)) : 0, other: true as const }] : rows;
}
