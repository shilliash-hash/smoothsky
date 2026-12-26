import { queryOptions } from "@tanstack/react-query";
import { getMissions } from "./missions.functions";
/** Slim board row returned by get_mission_board (docs/sql/0132). */
export type Mission = {
  id: string;
  category: "MEDEVAC" | "AOG" | "CHARTER" | "RELIEF" | string;
  status: "OPEN" | "ACCEPTED" | "COMPLETED" | string;
  origin_icao: string;
  destination_icao: string;
  /** CR-84 (docs/sql/0178): airports.name from the same get_mission_board call; absent before 0178 / unknown ICAO. */
  origin_name?: string | null;
  destination_name?: string | null;
  /** CR-95 (docs/sql/0190): the end is a business-aviation hub (Biz hub icon); absent before 0190. */
  origin_biz_hub?: boolean;
  destination_biz_hub?: boolean;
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
  /**
   * CR-62 (docs/sql/0151): distance (NM) from the caller's nearest airline aircraft that can actually fly the mission
   * (load, range, runway at destination, runway at origin: take-off if parked there, landing if it must reposition).
   * OPEN rows only; null when nothing in the fleet can fly it.
   */
  near_nm: number | null;
  near_registration: string | null;
  /** CR-62: why nothing in the caller's fleet can fly this OPEN offer (the furthest stage any aircraft reached). */
  fit_block?: MissionFitBlock | null;
  /**
   * CR-71 (docs/sql/0163): category pill = the tier range that may fly the mission, frozen at creation. The board only
   * returns pills matching the tiers of the caller's airline fleet; accept and the mission quote enforce it.
   * null = offer created before CR-71 (no tier limit).
   */
  aircraft_class?: MissionClass | null;
};
export type MissionFitBlock = "LOAD" | "RANGE" | "RUNWAY_DEST" | "RUNWAY_ORIGIN" | "TIER";

// ── CR-71 mission category pills (mirror of SQL mission_class_tier_ok, docs/sql/0163) ──────────────────────────────────
export type MissionClass =
  | "GA_T1_T3" | "BIZJET_T4" | "REGIONAL_T5" | "MEDIUM_T6" | "LONGHAUL_T7"
  | "CARGO_T2_T3" | "CARGO_T4_T5" | "CARGO_T6_T7";
export const MISSION_CLASSES: Record<MissionClass, { label: string; cargo: boolean; lo: number; hi: number }> = {
  GA_T1_T3: { label: "General Aviation - T1-T3", cargo: false, lo: 1, hi: 3 },
  BIZJET_T4: { label: "Bizjet - T4", cargo: false, lo: 4, hi: 4 },
  REGIONAL_T5: { label: "Regional - T5", cargo: false, lo: 5, hi: 5 },
  MEDIUM_T6: { label: "Medium Range - T6", cargo: false, lo: 6, hi: 6 },
  LONGHAUL_T7: { label: "Long Haul - T7", cargo: false, lo: 7, hi: 7 },
  CARGO_T2_T3: { label: "Cargo - T2-T3", cargo: true, lo: 2, hi: 3 },
  CARGO_T4_T5: { label: "Cargo - T4-T5", cargo: true, lo: 4, hi: 5 },
  CARGO_T6_T7: { label: "Cargo - T6-T7", cargo: true, lo: 6, hi: 7 },
};
export const MISSION_CLASS_ORDER = Object.keys(MISSION_CLASSES) as MissionClass[];
export const isMissionClass = (c: unknown): c is MissionClass => typeof c === "string" && c in MISSION_CLASSES;
/** May an aircraft of this tier fly a mission of this pill? No pill (pre-CR-71 offer) = any tier. */
export function missionClassAllows(c: string | null | undefined, tier: number | null | undefined) {
  if (!isMissionClass(c)) return true;
  const { lo, hi } = MISSION_CLASSES[c];
  return tier != null && tier >= lo && tier <= hi;
}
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

export type FitAircraft = { returned_at: string | null; location_icao: string; status?: string | null; registration?: string | null; type?: { cargo_kg: number | null; pax?: number | null; is_freighter?: boolean | null; tier?: number | null } | null };
/** Minimal mission shape the fit rules need (board rows, relay legs, previews). */
export type FitMission = { category: string; cargo_kg: number; passengers?: number | null; origin_icao: string; aircraft_class?: string | null };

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

export type MissionTab = "ALL" | "CHARTER" | "AOG" | "MEDEVAC" | "RELIEF" | "RELAY" | "OPS" | "AIRLIFT";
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
// Runway, range and freighter capacity are checked by the server (CR-62, docs/sql/0151: get_mission_board near_* /
// fit_block and accept_special_mission) with the same rule as the flight quote — the client never duplicates them.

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
  if (!missionClassAllows(m.aircraft_class, f.type.tier)) return false; // CR-71 pill

  return m.category === "CHARTER" ? charterFits(f, missionPax(m), m.cargo_kg) : cargoFits(f, m.cargo_kg, allCargoBonus);
}

/** Fleet fit for one board row: the charter or cargo variant, exactly as /missions shows it. */
export function missionFleetFitFor(fleet: FitAircraft[], m: FitMission, allCargoBonus: number) {
  // CR-71: only aircraft whose tier is inside the mission pill count (accept and the mission quote enforce the same).
  const eligible = fleet.filter((f) => missionClassAllows(m.aircraft_class, f.type?.tier));
  return m.category === "CHARTER"
    ? charterFleetFit(eligible, missionPax(m), m.cargo_kg, m.origin_icao)
    : missionFleetFit(eligible, m.cargo_kg, m.origin_icao, allCargoBonus);
}

/** Short requirement label for a mission load: "2,107 kg" or "45 PAX + 900 kg". */
export function missionRequirement(m: FitMission) {
  return m.category === "CHARTER"
    ? `${missionPax(m)} PAX + ${Number(m.cargo_kg).toLocaleString("en-US")} kg`
    : `${Number(m.cargo_kg).toLocaleString("en-US")} kg`;
}

/** Why an OPEN offer cannot be flown by the caller's fleet (server verdict, CR-62). */
export function missionBlockReason(m: Mission): string {
  switch (m.fit_block) {
    case "RANGE": return `Beyond your fleet's range (${Math.round(Number(m.distance_nm))} NM)`;
    case "RUNWAY_DEST": return `Runway at ${m.destination_icao} too short for your fleet`;
    case "RUNWAY_ORIGIN": return `Runway at ${m.origin_icao} too short for your fleet`;
    case "TIER": return isMissionClass(m.aircraft_class) ? `Needs a ${MISSION_CLASSES[m.aircraft_class].label} aircraft` : "Needs another aircraft class";
    default: return `No fitting aircraft (req. ${missionRequirement(m)})`;
  }
}

/** True when the server says no aircraft of the caller's airline can fly this OPEN offer. */
export const missionUnflyable = (m: Mission) => m.status === "OPEN" && !!m.fit_block;

/**
 * Board fit for one row, straight from get_mission_board (CR-62, docs/sql/0151): the server returns the nearest
 * airline aircraft that can really fly the mission (load, range, both runways), or fit_block when none can.
 *  - NEAR:     nearest fitting aircraft and its distance to the mission origin;
 *  - NONE:     nothing in the airline fleet can fly it → reason (load / range / runway);
 *  - NO_FLEET: the airline has no active aircraft.
 */
export type BoardFit =
  | { kind: "NEAR"; nm: number; registration: string }
  | { kind: "NONE"; reason: string }
  | { kind: "NO_FLEET" };

export function missionBoardFit(m: Mission, fleet: FitAircraft[]): BoardFit {
  if (!fleet.some((f) => !f.returned_at)) return { kind: "NO_FLEET" };
  if (m.near_registration && m.near_nm !== null) return { kind: "NEAR", nm: Math.round(Number(m.near_nm)), registration: m.near_registration };
  return { kind: "NONE", reason: missionBlockReason(m) };
}

/**
 * Dashboard community board: non-crisis OPEN offers the airline can actually fly, nearest fitting aircraft first
 * (CR-62 D2: offers nothing in the fleet can fly are not pinned at all). Without an airline fleet every offer stays
 * visible as a teaser, nearest first.
 */
export function communityBoardNotes(missions: Mission[], fleet: FitAircraft[], limit = 4): { mission: Mission; fit: BoardFit }[] {
  const dist = (f: BoardFit, m: Mission) => (f.kind === "NEAR" ? f.nm : (m.near_nm ?? Number.POSITIVE_INFINITY));
  return missions
    .filter((m) => m.status === "OPEN" && !m.is_crisis)
    .map((mission) => ({ mission, fit: missionBoardFit(mission, fleet) }))
    .filter(({ fit }) => fit.kind !== "NONE")
    .sort((a, b) => dist(a.fit, a.mission) - dist(b.fit, b.mission) || Number(b.mission.is_local) - Number(a.mission.is_local))
    .slice(0, limit);
}
