import { queryOptions } from "@tanstack/react-query";
import { getMissions } from "./missions.functions";
/** Slim board row returned by get_mission_board (docs/sql/0132). */
export type Mission = {
  id: string;
  category: "MEDEVAC" | "AOG" | "CHARTER" | "RELIEF" | string;
  status: "OPEN" | "ACCEPTED" | "COMPLETED" | string;
  origin_icao: string;
  destination_icao: string;
  distance_nm: number;
  cargo_kg: number;
  passengers: number;
  payout: number;
  deadline_hours: number;
  expires_at: string;
  deadline_at: string | null;
  accepted_by: string | null;
  flight_id: string | null;
  final_payout: number | null;
  delivered_late: boolean;
  is_crisis: boolean;
  crisis_tag: string | null;
  /** CR-50 Local Ops: spawned near recently active pilots, with a frozen title and story. */
  is_local: boolean;
  local_title: string | null;
  local_story: string | null;
  /** Distance (NM) from the caller's nearest active airline aircraft to the mission origin; OPEN rows only. */
  near_nm: number | null;
  near_registration: string | null;
};
export type MissionBoard = { missions: Mission[]; server_time: number };

/**
 * Shared by /missions and the Dashboard community board: one cached read, no polling, no focus refetch.
 * Accept / abandon / dispatch invalidate ["missions"] explicitly.
 */
export const missionsQuery = queryOptions({
  queryKey: ["missions"],
  queryFn: () => getMissions(),
  staleTime: 10 * 60_000,
  gcTime: 30 * 60_000,
  refetchInterval: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
});

/** Dashboard community board: non-crisis OPEN offers, nearest to the player's aircraft first (any distance when nothing is close). */
export function communityBoardNotes(missions: Mission[], limit = 4): Mission[] {
  return missions
    .filter((m) => m.status === "OPEN" && !m.is_crisis)
    .sort((a, b) => (a.near_nm ?? Number.POSITIVE_INFINITY) - (b.near_nm ?? Number.POSITIVE_INFINITY) || Number(b.is_local) - Number(a.is_local))
    .slice(0, limit);
}

/** Late delivery halves the fixed payout. */
export function missionPayout(payout: number, deadlineAt: string | null, at: number): { amount: number; late: boolean } {
  const late = !!deadlineAt && at > new Date(deadlineAt).getTime();
  return { amount: late ? Math.round(payout * 50) / 100 : payout, late };
}

type FitAircraft = { returned_at: string | null; location_icao: string; status?: string | null; registration?: string | null; type?: { cargo_kg: number | null; pax?: number | null; is_freighter?: boolean | null } | null };

/** Mission cargo capacity: PAX aircraft keep the mission cabin bonus, dedicated freighters (CR-43) fly their catalogue capacity. */
export function missionCargoCapacity(type: { cargo_kg: number | null; is_freighter?: boolean | null } | null | undefined, allCargoBonus: number) {
  return Math.floor((type?.cargo_kg ?? 0) * (1 + (type?.is_freighter ? 0 : allCargoBonus)));
}

/**
 * Can the player's active airline fleet carry a mission's cargo (All-Cargo bonus counted),
 * and is a capable aircraft parked and available at the origin? Accepting requires `atOrigin`.
 */
export function missionFleetFit(fleet: FitAircraft[], cargoKg: number, origin: string, allCargoBonus: number) {
  const capacity = (f: FitAircraft) => missionCargoCapacity(f.type, allCargoBonus);
  const active = fleet.filter((f) => !f.returned_at);
  const capable = active.filter((f) => capacity(f) >= cargoKg);
  const ready = capable.find((f) => f.location_icao === origin && (f.status ?? "AVAILABLE") === "AVAILABLE");
  return {
    capable: capable.length > 0,
    fleetMaxKg: active.reduce((max, f) => Math.max(max, capacity(f)), 0),
    atOrigin: !!ready,
    readyRegistration: ready?.registration ?? null,
    readyKg: ready ? capacity(ready) : 0,
    elsewhereIcao: capable.find((f) => f.location_icao !== origin)?.location_icao ?? null,
  };
}

export type MissionTab = "ALL" | "CHARTER" | "AOG" | "MEDEVAC" | "RELIEF" | "RELAY" | "AIRLIFT";
export const missionPax = (m: object) => Number((m as { passengers?: number | null }).passengers ?? 0);
/** Charter subtype: up to 20 PAX is VIP / Executive, larger groups are Group / Event. */
export const charterKind = (pax: number) => (pax <= 20 ? "VIP" : "GROUP");

/** Charter fit: exclusive cabin needs enough seats and standard hold space for mission baggage (no All-Cargo bonus). */
export function charterFleetFit(fleet: FitAircraft[], pax: number, baggageKg: number, origin: string) {
  const active = fleet.filter((f) => !f.returned_at);
  const ok = (f: FitAircraft) => (f.type?.pax ?? 0) >= pax && (f.type?.cargo_kg ?? 0) >= baggageKg;
  const capable = active.filter(ok);
  const ready = capable.find((f) => f.location_icao === origin && (f.status ?? "AVAILABLE") === "AVAILABLE");
  return {
    capable: capable.length > 0,
    fleetMaxPax: active.reduce((max, f) => Math.max(max, f.type?.pax ?? 0), 0),
    atOrigin: !!ready,
    readyRegistration: ready?.registration ?? null,
    elsewhereIcao: capable.find((f) => f.location_icao !== origin)?.location_icao ?? null,
  };
}
