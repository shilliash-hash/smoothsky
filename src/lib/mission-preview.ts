import { distanceNm, type Coordinates } from "./dispatch-engine";
import { aircraftFitsMission, type FitMission } from "./missions";

export type MissionAirport = Coordinates & { icao: string; name: string; longest_runway_ft: number | null };
export type PreviewAircraft = {
  id: string; registration: string; location_icao: string; returned_at: string | null; status: string;
  reserved_by?: string | null; reserved_until?: string | null; maintenance_status?: string | null;
  type: { cargo_kg: number | null; pax: number | null; model?: string; cruise_kts?: number | null; is_freighter?: boolean | null; tier?: number | null } | null;
};
type PreviewMission = FitMission;

/** Advisory capacity/location ranking; acceptance and dispatch remain authoritative SQL actions. */
export function findNearestFittingAircraft(fleet: PreviewAircraft[], mission: PreviewMission, airports: MissionAirport[], bonus: number, now: number) {
  const fitting = fleet.filter(f => aircraftFitsMission(f, mission, bonus));
  const origin = airports.find(a => a.icao === mission.origin_icao);
  const candidates = fitting.map(aircraft => {
    const airport = airports.find(a => a.icao === aircraft.location_icao);
    const ferryNm = aircraft.location_icao === mission.origin_icao ? 0 : origin && airport ? distanceNm(airport, origin) : null;
    const reserved = !!aircraft.reserved_by && (!aircraft.reserved_until || Date.parse(aircraft.reserved_until) > now);
    const available = aircraft.status === "AVAILABLE" && !reserved && aircraft.maintenance_status !== "AOG" && aircraft.maintenance_status !== "MAJOR_DEFECT";
    return { aircraft, airport: airport ?? null, ferryNm, available };
  });
  candidates.sort((a, b) => Number(b.available) - Number(a.available) || (a.ferryNm ?? Infinity) - (b.ferryNm ?? Infinity) || a.aircraft.registration.localeCompare(b.aircraft.registration));
  return { capable: fitting.length > 0, nearest: candidates[0] ?? null, incompleteLocations: candidates.some(c => c.available && c.ferryNm === null) };
}
