/**
 * CR-146 (docs/sql/0231): the last 20 completed flights of all players, for the "Recent global" board view.
 * One small read when the view is first shown. No polling: a reopened board asks again only after RECENT_STALE_MS.
 */
import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import {
  boardFlightNumber,
  boardStatuses,
  boardTone,
  boardUtcTime,
  type DepartureBoardRow,
} from "./departures-board";

export type WorldRecentFlight = {
  id: string;
  flight_number: string | null;
  origin_icao: string;
  destination_icao: string;
  completed_at: string;
  distance_nm: number | null;
  airline_name: string;
  aircraft_model: string;
  registration: string;
  is_own: boolean;
};

export const RECENT_STALE_MS = 10 * 60_000;

export const worldRecentQuery = queryOptions({
  queryKey: ["world-recent-flights"],
  queryFn: async () => {
    const { data, error } = await supabase.rpc("world_recent_flights" as never);
    if (error) throw new Error(error.message);
    return (data ?? []) as unknown as WorldRecentFlight[];
  },
  staleTime: RECENT_STALE_MS,
  gcTime: 60 * 60_000,
  refetchInterval: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
});

/** "just now", "25 min ago", "3 h ago", "2 d ago". */
export function landedAgo(iso: string, now: number) {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  if (!(minutes >= 1)) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h ago`;
  return `${Math.floor(minutes / 1440)} d ago`;
}

export const flightDistance = (nm: number | null) =>
  nm === null ? null : `${nm.toLocaleString("en-US")} NM`;

export function worldRecentBoardRow(f: WorldRecentFlight, now: number): DepartureBoardRow {
  return {
    id: f.id,
    time: boardUtcTime(f.completed_at),
    flight: boardFlightNumber(f.flight_number),
    origin: f.origin_icao,
    destination: f.destination_icao,
    aircraft: `${f.registration} · ${f.aircraft_model}`,
    detail: [f.airline_name, landedAgo(f.completed_at, now), flightDistance(f.distance_nm)]
      .filter(Boolean)
      .join(" · "),
    status: boardStatuses["COMPLETED"]!,
    tone: boardTone("COMPLETED"),
    own: f.is_own,
  };
}
