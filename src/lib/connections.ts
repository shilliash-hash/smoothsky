/**
 * CR-128 (docs/sql/0219): connecting passengers. Part of the passengers who stay at your hub after a landing want to fly on and wait
 * 48 h for a dispatch to their destination. One read (my_connections) is shared by the Dashboard, the radar airport card and Dispatch.
 * No polling: it is refreshed after the player's own landing (dashboardRefreshKeys), after a dispatch or cancellation, or by hand.
 * Every number is decided in SQL; this file only formats.
 */
import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

/** PICKUP = passengers waiting at another airline's hub for a flight to one of yours. */
export type ConnectionKind = "OWN" | "ROUTE" | "ALLIANCE" | "FOREIGN" | "PICKUP";
export type ConnectionRow = {
  from: string;
  to: string;
  pax: number;
  /** Earliest deadline to dispatch. */
  expires_at: string;
  kind: ConnectionKind;
  airline: string | null;
  ally: boolean;
  flight_number: string | null;
};
export type ConnectionHub = { icao: string; satisfaction: number; week_ago: number; waiting: number };
export type ConnectionBoard = { enabled: boolean; eligible: boolean; hubs: ConnectionHub[]; rows: ConnectionRow[]; ttl_hours?: number; server_time?: number };

export type FlightConnections = {
  landed: number;
  finished: number | null;
  pool: number;
  onward: number;
  boarded: { from: string; pax: number; status: "ABOARD" | "DELIVERED" | "RETURNED" | "LOST" | "VOIDED" }[];
  created: { to: string; pax: number; kind: ConnectionKind; airline: string | null; flight_number: string | null; waiting: number }[];
  satisfaction: { icao: string; before: number; after: number }[];
  ttl_hours: number;
};

export const CONNECTIONS_KEY = ["connections"] as const;
const missingFn = (e: { code?: string; message?: string }) =>
  e.code === "PGRST202" || e.code === "42883" || /could not find the function/i.test(e.message ?? "");

/** null before migration 0219 is on the server: every place that uses it then shows nothing. */
export const connectionsQuery = queryOptions({
  queryKey: CONNECTIONS_KEY,
  queryFn: async () => {
    const { data, error } = await supabase.rpc("my_connections" as never);
    if (error) {
      if (missingFn(error)) return null;
      throw new Error(error.message);
    }
    return data as unknown as ConnectionBoard;
  },
  staleTime: 10 * 60_000,
  gcTime: 60 * 60_000,
  refetchInterval: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
});

export async function readFlightConnections(flightId: string): Promise<FlightConnections | null> {
  const { data, error } = await supabase.rpc("flight_connections" as never, { p_flight: flightId } as never);
  if (error) {
    if (missingFn(error)) return null;
    throw new Error(error.message);
  }
  return data as unknown as FlightConnections;
}

/** Debrief: read once when it is opened. */
export const flightConnectionsQuery = (flightId: string) =>
  queryOptions({
    queryKey: ["flight-connections", flightId],
    queryFn: () => readFlightConnections(flightId),
    staleTime: 10 * 60_000,
    refetchInterval: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

/** The board only when the feature is on and offered to this player. */
export const activeConnections = (b: ConnectionBoard | null | undefined) => (b?.enabled && b.eligible ? b : null);

/** Rows still inside their deadline: a cached board can be up to 10 minutes old, or older while a tab stays open. */
export const liveRows = (b: ConnectionBoard | null | undefined, now: number) =>
  (activeConnections(b)?.rows ?? []).filter((r) => r.pax > 0 && Date.parse(r.expires_at) > now);

export const waitingTotal = (rows: ConnectionRow[]) => rows.reduce((n, r) => n + r.pax, 0);

export const waitingOn = (b: ConnectionBoard | null | undefined, from: string | undefined, to: string | undefined, now: number) =>
  from && to ? (liveRows(b, now).find((r) => r.from === from && r.to === to) ?? null) : null;

export const connectionHub = (b: ConnectionBoard | null | undefined, icao: string) => activeConnections(b)?.hubs.find((h) => h.icao === icao) ?? null;

/** "31 h", or "40 min" in the last hour. */
export function timeLeft(expiresAt: string, now: number) {
  const min = Math.max(0, Math.floor((Date.parse(expiresAt) - now) / 60_000));
  return min >= 60 ? `${Math.floor(min / 60)} h` : `${min} min`;
}
export const isUrgent = (expiresAt: string, now: number) => Date.parse(expiresAt) - now < 12 * 3_600_000;

/** Seats of a planned flight: connecting passengers board first (mirrors connections_board()). */
export function seatSplit(passengers: number, seats: number, waiting: number) {
  const connecting = Math.min(Math.max(0, waiting), Math.max(0, passengers));
  return { connecting, local: Math.max(0, passengers - connecting), empty: Math.max(0, seats - passengers), left: Math.max(0, waiting - connecting) };
}

export function destinationLabel(r: { kind: ConnectionKind; airline: string | null; ally?: boolean; flight_number: string | null }) {
  if (r.flight_number) return `Your route · ${r.flight_number}`;
  if (r.kind === "PICKUP") return `Pick up at ${r.airline ?? "another airline"}${r.ally ? " · Alliance" : ""}`;
  if (r.kind === "ALLIANCE") return `Alliance · ${r.airline ?? "partner hub"}`;
  if (r.kind === "FOREIGN") return `${r.airline ?? "Another airline"} hub`;
  return r.kind === "ROUTE" ? "Your route" : "Your hub";
}
export const destinationTone = (r: { kind: ConnectionKind; ally?: boolean }) =>
  r.kind === "OWN" || r.kind === "ROUTE" ? "text-primary" : r.kind === "ALLIANCE" || r.ally ? "text-radar-range" : "text-muted-foreground";

/** Change against a week ago, ignoring noise under one point. */
export const satisfactionTrend = (h: Pick<ConnectionHub, "satisfaction" | "week_ago">) =>
  h.satisfaction - h.week_ago >= 1 ? "up" : h.week_ago - h.satisfaction >= 1 ? "down" : "flat";
export const trendArrow = { up: "▲", down: "▼", flat: "" } as const;

/** Where to fly passengers to start connections: every own hub by ICAO (a company has at most a few), "your hub" before any is known. */
export const hubTargets = (hubs: { icao: string }[]) => {
  const codes = hubs.map(h => h.icao);
  if (codes.length > 3) return "any of your hubs";
  return codes.length < 2 ? codes[0] ?? "your hub" : `${codes.slice(0, -1).join(", ")} or ${codes[codes.length - 1]}`;
};
