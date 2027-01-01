import type { LiveRadarFlight } from "@/lib/live-radar";

/** "world" (CR-146) = recent landings of every airline. */
export type BoardView = "active" | "recent" | "global" | "world";
export type BoardTone = "amber" | "mint" | "alert";

/** Pre-normalised row: the departures board never queries, it only renders data a page already holds in cache. */
export type DepartureBoardRow = {
  id: string;
  time: string;
  flight: string;
  origin: string;
  destination: string;
  aircraft: string;
  detail: string;
  status: string;
  tone: BoardTone;
  own?: boolean;
};

export const boardStatuses: Record<string, string> = { EN_ROUTE: "EN ROUTE", DISPATCHED: "READY", DIVERTED: "DIVERTED", COMPLETED: "ARRIVED", CANCELLED: "CANCELLED" };

export const boardUtcTime = (iso: string | null | undefined) => iso ? new Date(iso).toLocaleTimeString("en-GB", { timeZone: "UTC", hour: "2-digit", minute: "2-digit" }) : "--:--";

export const boardTone = (status: string): BoardTone => status === "CANCELLED" ? "alert" : status === "EN_ROUTE" || status === "COMPLETED" ? "mint" : "amber";

export const boardFlightNumber = (flightNumber: string | null | undefined) => (flightNumber ?? "—").padEnd(8, " ");

/** One live-radar flight as a board row; `source` is an optional extra remark (e.g. ACARS link state). */
export function liveRadarBoardRow(f: LiveRadarFlight, source?: string): DepartureBoardRow {
  const eta = f.status === "EN_ROUTE" ? ` · ETA ${boardUtcTime(f.eta_at)}` : "";
  return {
    id: f.id,
    time: boardUtcTime(f.departed_at),
    flight: boardFlightNumber(f.flight_number),
    origin: f.origin_icao,
    destination: f.destination_icao,
    aircraft: `${f.registration} · ${f.aircraft_model}`,
    detail: [f.airline_name, source].filter(Boolean).join(" · ") + eta,
    status: boardStatuses[f.status] ?? f.status,
    tone: boardTone(f.status),
    own: f.is_own,
  };
}
