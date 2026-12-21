/**
 * CR-96 (docs/sql/0191): Hub Connections and the hub development bonus.
 * One read (get_hub_connections) is shared by /missions, the radar, Dispatch and the Home base panel. No polling: offers change once
 * a day (03:20 UTC); the player's own claim / landing invalidates the key. Every rule and every SC is decided in SQL.
 */
import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { distanceNm, type Coordinates } from "./dispatch-engine";

export type HubClaim = {
  aircraft_id: string;
  registration: string | null;
  aircraft_icao: string | null;
  current_icao: string;
  remaining_nm: number;
  /** A stopover must bring the aircraft at least this much closer to the destination. */
  min_progress_nm: number;
  sectors: number;
  in_flight: boolean;
  deadline_at: string | null;
  pending_sc: number;
  paid_sc: number | null;
  late: boolean;
};
export type HubConnection = {
  id: string;
  hub_icao: string;
  hub_name: string | null;
  hub_country: string | null;
  hub_lat: number;
  hub_lon: number;
  dest_icao: string;
  dest_name: string | null;
  dest_country: string | null;
  dest_lat: number;
  dest_lon: number;
  dest_runway_ft: number | null;
  hub_level: number;
  /** Premium as a share of the settled flight revenue, frozen when the connection is published. */
  pct: number;
  distance_nm: number;
  status: "OPEN" | "CLAIMED" | "COMPLETED";
  open_to_all_at: string;
  expires_at: string;
  mine: boolean;
  /** The caller recently developed this hub: may claim before open_to_all_at. */
  priority: boolean;
  claim: HubClaim | null;
};
export type MyHub = { icao: string; level: number; pct: number; flights: number; active: boolean };
export type HubBoard = {
  enabled: boolean;
  bonus_enabled: boolean;
  connections: HubConnection[];
  my_hubs: MyHub[];
  need_flights: number;
  active_days: number;
  min_level: number;
  max_sectors: number;
  deadline_hours: number;
  late_factor: number;
  used_today: boolean;
  server_time: number;
};
export type HubStop = { icao: string; name: string; country: string; size: number; from_nm: number; to_nm: number; detour_nm: number };
export type HubAircraft = {
  id: string;
  registration: string;
  location_icao: string;
  returned_at: string | null;
  status: string;
  ownership?: string | null;
  type: { range_nm?: number | null; model?: string } | null;
};

export const HUB_CONNECTIONS_KEY = ["hub-connections"] as const;
const missingFn = (e: { code?: string; message?: string }) =>
  e.code === "PGRST202" || e.code === "42883" || /could not find the function/i.test(e.message ?? "");

/** null before migration 0191 is on the server: every place that uses it then shows nothing. */
export const hubConnectionsQuery = queryOptions({
  queryKey: HUB_CONNECTIONS_KEY,
  queryFn: async () => {
    const { data, error } = await supabase.rpc("get_hub_connections" as never);
    if (error) {
      if (missingFn(error)) return null;
      throw new Error(error.message);
    }
    return data as unknown as HubBoard;
  },
  staleTime: 10 * 60_000,
  gcTime: 60 * 60_000,
  refetchInterval: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
});

/** Only after the player presses "Find stopovers". */
export const hubStopsQuery = (id: string, from: string, enabled: boolean) =>
  queryOptions({
    queryKey: ["hub-connection-stops", id, from],
    enabled,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("hub_connection_stops" as never, { p_id: id } as never);
      if (error) throw new Error(error.message);
      return (data ?? []) as unknown as HubStop[];
    },
    staleTime: 60 * 60_000,
    refetchInterval: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

export async function claimHubConnection(id: string, aircraft: string) {
  const { error } = await supabase.rpc("claim_hub_connection" as never, { p_id: id, p_aircraft: aircraft } as never);
  if (error) throw new Error(error.message);
}
export async function releaseHubConnection(id: string) {
  const { error } = await supabase.rpc("release_hub_connection" as never, { p_id: id } as never);
  if (error) throw new Error(error.message);
}

/** "+25 %" / "+2.5 %" */
export const pctLabel = (share: number) => `+${Math.round(Number(share) * 1000) / 10} %`;

export type HubRowState = "MINE" | "DONE" | "OPEN" | "PRIORITY" | "LOCKED";
/** PRIORITY = still reserved for developers and the caller is one; LOCKED = reserved and the caller is not. */
export function hubRowState(c: Pick<HubConnection, "mine" | "status" | "priority" | "open_to_all_at">, now: number): HubRowState {
  if (c.mine) return c.status === "COMPLETED" ? "DONE" : "MINE";
  if (Date.parse(c.open_to_all_at) <= now) return "OPEN";
  return c.priority ? "PRIORITY" : "LOCKED";
}

/** Fewest flights the aircraft needs (same 10 % margin as the SQL reach check); null = not reachable within the sector limit. */
export function hubSectors(distance: number, range: number, maxSectors: number) {
  if (!(range > 0)) return null;
  if (distance <= range) return 1;
  const n = Math.max(2, Math.ceil(distance / (range * 0.9)));
  return n <= maxSectors ? n : null;
}

/** Aircraft the player can assign now: own airline fleet, parked at the hub, not a single-flight rental, within reach. Longest range first. */
export function hubAircraft<T extends HubAircraft>(fleet: T[], c: Pick<HubConnection, "hub_icao" | "distance_nm">, maxSectors: number): T[] {
  return fleet
    .filter((f) => !f.returned_at && f.status === "AVAILABLE" && f.ownership !== "RENTAL" && f.location_icao === c.hub_icao
      && hubSectors(c.distance_nm, Number(f.type?.range_nm ?? 0), maxSectors) !== null)
    .sort((a, b) => Number(b.type?.range_nm ?? 0) - Number(a.type?.range_nm ?? 0) || a.registration.localeCompare(b.registration));
}

export type HubFlightHint =
  | { kind: "CONNECTION"; state: "FINAL" | "STOP" | "NO_PROGRESS"; connection: HubConnection; amount: number }
  | { kind: "HUB"; hub: MyHub; amount: number };

/**
 * What the flight being planned in Dispatch earns on top of its revenue. Mirrors hub_dev_stamp() / hub_dev_settle(); advisory only,
 * SQL decides at dispatch. `revenue` = ticket + cargo revenue of the quote.
 */
export function hubFlightHint(
  board: HubBoard | null | undefined,
  flight: { aircraftId: string; origin: string; destination: (Coordinates & { icao: string }) | null; distance: number; revenue: number; ferry: boolean },
): HubFlightHint | null {
  const { destination: to } = flight;
  if (!board || !to || flight.ferry || !(flight.revenue > 0) || to.icao === flight.origin || flight.distance < 20) return null;
  const c = board.connections.find((x) => x.mine && x.status === "CLAIMED" && x.claim?.aircraft_id === flight.aircraftId
    && x.claim.current_icao === flight.origin && !x.claim.in_flight);
  let stalled: HubFlightHint | null = null;
  if (c?.claim) {
    const left = to.icao === c.dest_icao ? 0 : distanceNm({ lat: Number(to.lat), lon: Number(to.lon) }, { lat: c.dest_lat, lon: c.dest_lon });
    const gain = c.claim.remaining_nm - left;
    const amount = flight.revenue * Math.min(1, Math.max(0, gain) / flight.distance) * c.pct;
    if (left === 0) return { kind: "CONNECTION", state: "FINAL", connection: c, amount };
    if (c.claim.sectors + 1 < board.max_sectors && gain >= c.claim.min_progress_nm) return { kind: "CONNECTION", state: "STOP", connection: c, amount };
    stalled = { kind: "CONNECTION", state: "NO_PROGRESS", connection: c, amount: 0 };
  }
  if (stalled) return stalled;
  if (!board.bonus_enabled) return null;
  const hub = board.my_hubs
    .filter((h) => h.active && h.pct > 0 && (h.icao === flight.origin || h.icao === to.icao))
    .sort((a, b) => b.level - a.level || Number(b.icao === flight.origin) - Number(a.icao === flight.origin))[0];
  return hub ? { kind: "HUB", hub, amount: flight.revenue * hub.pct } : null;
}

/** Line for a base card: "Hub bonus +2 %" or what is missing. null = level 1 or switched off. */
export function hubBonusLine(board: HubBoard | null | undefined, icao: string) {
  const h = board?.bonus_enabled ? board.my_hubs.find((x) => x.icao === icao) : undefined;
  if (!board || !h || h.level < 2 || !(h.pct > 0)) return null;
  return h.active
    ? `Hub bonus ${pctLabel(h.pct)} on your flights here`
    : `Hub bonus ${pctLabel(h.pct)} after ${Math.max(0, board.need_flights - h.flights)} more ${board.need_flights - h.flights === 1 ? "flight" : "flights"} here (${h.flights}/${board.need_flights} in ${board.active_days} days)`;
}
