import { queryOptions } from "@tanstack/react-query";
import { getMissions } from "./missions.functions";
export const missionsQuery = queryOptions({ queryKey: ["missions"], queryFn: () => getMissions(), staleTime: 2 * 60_000, refetchInterval: false });

export type Mission = Awaited<ReturnType<typeof getMissions>>["missions"][number];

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

export type MissionTab = "ALL" | "CHARTER" | "AOG" | "MEDEVAC" | "RELIEF" | "RELAY";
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
