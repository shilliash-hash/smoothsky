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


/** Late delivery halves the fixed payout. */
export function missionPayout(payout: number, deadlineAt: string | null, at: number): { amount: number; late: boolean } {
  const late = !!deadlineAt && at > new Date(deadlineAt).getTime();
  return { amount: late ? Math.round(payout * 50) / 100 : payout, late };
}

export type FitAircraft = { returned_at: string | null; location_icao: string; status?: string | null; registration?: string | null; type?: { cargo_kg: number | null; pax?: number | null; is_freighter?: boolean | null } | null };
/** Minimal mission shape the fit rules need (board rows, relay legs, previews). */
export type FitMission = { category: string; cargo_kg: number; passengers?: number | null; origin_icao: string };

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
  const capable = active.filter((f) => cargoFits(f, cargoKg, allCargoBonus));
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
  const capable = active.filter((f) => charterFits(f, pax, baggageKg));
  const ready = capable.find((f) => f.location_icao === origin && (f.status ?? "AVAILABLE") === "AVAILABLE");
  return {
    capable: capable.length > 0,
    fleetMaxPax: active.reduce((max, f) => Math.max(max, f.type?.pax ?? 0), 0),
    atOrigin: !!ready,
    readyRegistration: ready?.registration ?? null,
    elsewhereIcao: capable.find((f) => f.location_icao !== origin)?.location_icao ?? null,
  };
}

// ── Single source of truth for "does this aircraft fit this mission" ─────────────────────────────────────────────
// Used by /missions (row status + Accept gate), the mission/relay preview (nearest fitting aircraft) and the Dashboard
// community board. Mirrors accept_special_mission (docs/sql/0089): cargo = catalogue cargo × (1 + All-Cargo bonus),
// dedicated freighters (CR-43) without the bonus; charters = seats ≥ PAX and standard hold ≥ baggage (no bonus).
// Runway length is not part of mission acceptance (neither SQL nor UI), so it is deliberately not checked here.

/** Cargo missions (MEDEVAC / AOG / RELIEF / relay legs). */
export function cargoFits(f: FitAircraft, cargoKg: number, allCargoBonus: number) {
  return missionCargoCapacity(f.type, allCargoBonus) >= cargoKg;
}

/** Exclusive charter cabin: enough seats and hold space for the party's baggage. */
export function charterFits(f: FitAircraft, pax: number, baggageKg: number) {
  return (f.type?.pax ?? 0) >= pax && (f.type?.cargo_kg ?? 0) >= baggageKg;
}

/** Active (not returned) aircraft with a known type that can fly this mission. */
export function aircraftFitsMission(f: FitAircraft, m: FitMission, allCargoBonus: number) {
  if (f.returned_at || !f.type) return false;
  return m.category === "CHARTER" ? charterFits(f, missionPax(m), m.cargo_kg) : cargoFits(f, m.cargo_kg, allCargoBonus);
}

/** Fleet fit for one board row: the charter or cargo variant, exactly as /missions shows it. */
export function missionFleetFitFor(fleet: FitAircraft[], m: FitMission, allCargoBonus: number) {
  return m.category === "CHARTER"
    ? charterFleetFit(fleet, missionPax(m), m.cargo_kg, m.origin_icao)
    : missionFleetFit(fleet, m.cargo_kg, m.origin_icao, allCargoBonus);
}

/** Short requirement label for a mission load: "2,107 kg" or "45 PAX + 900 kg". */
export function missionRequirement(m: FitMission) {
  return m.category === "CHARTER"
    ? `${missionPax(m)} PAX + ${Number(m.cargo_kg).toLocaleString("en-US")} kg`
    : `${Number(m.cargo_kg).toLocaleString("en-US")} kg`;
}

/**
 * Where the player's nearest FITTING aircraft is, for a board row.
 * get_mission_board (docs/sql/0132) returns near_nm / near_registration for the nearest airline aircraft of ANY size,
 * and the client has no airport coordinates (by design: no catalogue download). So, without extra queries:
 *  - NEAR:     the server's nearest aircraft fits → its distance is the nearest fitting distance;
 *  - ELSEWHERE: it does not fit, but another aircraft does → show that aircraft and its airport, no NM
 *              (it is at least near_nm away; /missions Preview computes the exact ferry distance);
 *  - NONE:     nothing in the airline fleet fits → red "No fitting aircraft (req. …)";
 *  - NO_FLEET: the airline has no active aircraft.
 */
export type BoardFit =
  | { kind: "NEAR"; nm: number; registration: string }
  | { kind: "ELSEWHERE"; registration: string | null; icao: string; minNm: number | null }
  | { kind: "NONE"; requirement: string }
  | { kind: "NO_FLEET" };

export function missionBoardFit(m: Mission, fleet: FitAircraft[], allCargoBonus: number): BoardFit {
  const active = fleet.filter((f) => !f.returned_at);
  if (active.length === 0) return { kind: "NO_FLEET" };
  const fitting = active.filter((f) => aircraftFitsMission(f, m, allCargoBonus));
  if (fitting.length === 0) return { kind: "NONE", requirement: missionRequirement(m) };
  const nearFits = m.near_nm !== null && !!m.near_registration && fitting.some((f) => f.registration === m.near_registration);
  if (nearFits) return { kind: "NEAR", nm: Math.round(Number(m.near_nm)), registration: m.near_registration! };
  const atOrigin = fitting.find((f) => f.location_icao === m.origin_icao);
  if (atOrigin) return { kind: "NEAR", nm: 0, registration: atOrigin.registration ?? "Aircraft" };
  const best = fitting.find((f) => (f.status ?? "AVAILABLE") === "AVAILABLE") ?? fitting[0]!; // fitting is non-empty here
  return { kind: "ELSEWHERE", registration: best.registration ?? null, icao: best.location_icao, minNm: m.near_nm !== null ? Math.round(Number(m.near_nm)) : null };
}

const BOARD_FIT_RANK: Record<BoardFit["kind"], number> = { NEAR: 0, ELSEWHERE: 1, NONE: 2, NO_FLEET: 3 };

/**
 * Dashboard community board: non-crisis OPEN offers. Offers the airline can actually fly come first (nearest fitting
 * aircraft first), then fitting-but-farther ones, then offers nothing in the fleet can carry.
 */
export function communityBoardNotes(missions: Mission[], fleet: FitAircraft[], allCargoBonus: number, limit = 4): { mission: Mission; fit: BoardFit }[] {
  const dist = (f: BoardFit, m: Mission) => (f.kind === "NEAR" ? f.nm : (m.near_nm ?? Number.POSITIVE_INFINITY));
  return missions
    .filter((m) => m.status === "OPEN" && !m.is_crisis)
    .map((mission) => ({ mission, fit: missionBoardFit(mission, fleet, allCargoBonus) }))
    .sort((a, b) =>
      BOARD_FIT_RANK[a.fit.kind] - BOARD_FIT_RANK[b.fit.kind]
      || dist(a.fit, a.mission) - dist(b.fit, b.mission)
      || Number(b.mission.is_local) - Number(a.mission.is_local))
    .slice(0, limit);
}
