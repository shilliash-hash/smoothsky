import { queryOptions } from "@tanstack/react-query";
import { getAirliftBoard, getAirliftContributors } from "./airlift.functions";

// CR-49 Disaster Relief Airlift (docs/sql/0133). Every ACARS dispatch matching the zone is enlisted by the server at
// dispatch time; the client only reads one slim board, cached 5 min, never polled. Own arrivals invalidate it
// (dashboardRefreshKeys), so progress moves when the player lands without any timer.

export type AirliftDirection = "SUPPLY_KG" | "EVAC_PAX";
export type AirliftStatus = "ACTIVE" | "SUCCEEDED" | "PARTIAL" | "FAILED" | "HIDDEN";
export type AirliftZoneAirport = { icao: string; name: string; role: "STRIP" | "GATEWAY"; credit_factor: number; nm: number; lat: number; lon: number; runway_ft: number | null };
export type AirliftWebNode = { icao: string; lat: number; lon: number; flights: number; units: number };
export type AirliftRow = {
  flight_number: string | null; source: "AIRLIFT" | "RELIEF" | "MEDEVAC" | "RELAY"; origin: string; dest: string;
  status: "RESERVED" | "CREDITED" | "REJECTED" | "RELEASED" | "INELIGIBLE"; reason: string | null;
  reserved: number; credit: number; decay: number; zone_factor: number; created_at: string;
};
export type AirliftBoard = {
  id: string; kind: string; direction: AirliftDirection; title: string; headline: string | null; status: AirliftStatus;
  goal: number; delivered: number; reserved: number;
  opens_at: string; deadline_at: string; extended: boolean; goal_reached_at: string | null; finalized_at: string | null;
  payout_pct: number | null; bonus_paid: number | null; bonus_pool_estimate: number;
  epi_lat: number; epi_lon: number; zone_radius_nm: number; min_nm: number;
  rules: {
    reservation_pct: number; min_load_kg: number; min_load_pax: number; min_load_pct: number; cluster_nm: number;
    decay_step_pct: number; decay_floor_pct: number; bonus_pool_pct: number; solo_free_share: number; solo_min_factor: number;
    extension_hours: number; extension_min_pct: number;
  };
  pilots: number; flights: number;
  zone: AirliftZoneAirport[];
  web: AirliftWebNode[];
  me: { flights: number; credit: number; bonus: number | null; badges: { kind: "PARTICIPANT" | "PIONEER"; rank: number | null }[]; rows: AirliftRow[] };
};
export type AirliftContributors = {
  top: { rank: number; name: string; icao_code: string; flights: number; credit: number; regions: number; is_me: boolean }[];
  me: { rank: number; flights: number; credit: number; regions: number } | null;
};

export const airliftBoardQuery = queryOptions({
  queryKey: ["airlift-board"],
  queryFn: () => getAirliftBoard(),
  staleTime: 5 * 60_000,
  gcTime: 30 * 60_000,
  refetchInterval: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
});

export const airliftContributorsQuery = (airlift: string) => queryOptions({
  queryKey: ["airlift-contributors", airlift],
  queryFn: () => getAirliftContributors({ data: { airlift } }),
  staleTime: 5 * 60_000,
  gcTime: 10 * 60_000,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
});

const n = (v: unknown) => (typeof v === "number" ? v : Number(v ?? 0)) || 0;

/** "12.4 t" / "850 kg" for SUPPLY, "120 PAX" for EVAC. */
export function airliftUnits(value: number, direction: AirliftDirection) {
  const v = n(value);
  if (direction === "EVAC_PAX") return `${Math.round(v).toLocaleString("en-US")} PAX`;
  return v >= 1000 ? `${(v / 1000).toFixed(v >= 100_000 ? 0 : 1)} t` : `${Math.round(v)} kg`;
}

export function airliftProgress(b: Pick<AirliftBoard, "goal" | "delivered" | "reserved">) {
  const goal = Math.max(n(b.goal), 1);
  const delivered = Math.min(n(b.delivered) / goal, 1);
  const reserved = Math.min(n(b.reserved) / goal, 1 - delivered);
  return { delivered, reserved, pct: Math.floor((n(b.delivered) / goal) * 100) };
}

/** D4: share of the bonus pool unlocked at the current progress. */
export const airliftPayoutPct = (progress: number) => (progress >= 1 ? 1 : progress >= 0.75 ? 0.5 : progress >= 0.5 ? 0.25 : 0);

/** D1: bonus factor for one player's share of the bar (full to 40 %, linear down to 50 % at 100 %). */
export function airliftSoloFactor(share: number, free = 0.4, min = 0.5) {
  if (share <= free) return 1;
  return 1 - (1 - min) * Math.min(1, (share - free) / Math.max(1 - free, 0.0001));
}

export const AIRLIFT_REASON: Record<string, string> = {
  INSIDE_ZONE: "starts inside the disaster zone",
  TOO_SHORT: "shorter than the minimum distance",
  LOAD_TOO_SMALL: "load below the Airlift minimum",
  NOT_ACARS: "not flown with ACARS",
  FERRY: "ferry flight",
  PILOT_BUSY: "pilot already has an open Airlift flight",
  GOAL_RESERVED: "goal fully reserved by flights in the air",
  GOAL_REACHED: "goal already reached",
  DEADLINE: "after the deadline",
  WRONG_DIRECTION: "wrong direction for this Airlift",
  LANDED_AFTER_DEADLINE: "landed after the deadline",
  WRONG_DESTINATION: "did not land at the zone airport",
  ACARS_REVIEW_FLAG: "ACARS review flag",
  TRACK_TOO_SHORT: "tracked distance too short",
  SEVERE_LANDING: "cargo destroyed in a severe landing",
  AIRLIFT_CLOSED: "Airlift closed",
  FLIGHT_CANCELLED: "flight cancelled",
  FLIGHT_ABANDONED: "flight abandoned",
  HIDDEN: "Airlift withdrawn",
};

export const airliftReason = (r: string | null | undefined) => (r ? AIRLIFT_REASON[r] ?? r.toLowerCase().replace(/_/g, " ") : "");

/** Great-circle NM (same formula as airport_distance_nm, for the dispatch hint only). */
export function gcNm(aLat: number, aLon: number, bLat: number, bLon: number) {
  const r = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(r(bLat - aLat) / 2) ** 2 + Math.cos(r(aLat)) * Math.cos(r(bLat)) * Math.sin(r(bLon - aLon) / 2) ** 2;
  return 3440.065 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

type Pt = { icao: string; lat: number; lon: number };
export type AirliftHint =
  | { state: "enlist"; zone: AirliftZoneAirport; credit: number; capped: boolean }
  | { state: "blocked"; zone: AirliftZoneAirport; reason: string };

/**
 * Pre-dispatch hint computed from the cached board only (no extra request). Mirrors the server checks that the client
 * can know; the server decides at dispatch (pilot busy, supply-web weight, reservations taken meanwhile).
 */
export function airliftDispatchHint(b: AirliftBoard | null | undefined, origin: Pt | null | undefined, destination: Pt | null | undefined,
  load: { cargoKg: number; passengers: number; capacityKg: number; seats: number }, opts: { ferry: boolean; acars: boolean }): AirliftHint | null {
  if (!b || b.status !== "ACTIVE" || !origin || !destination) return null;
  const supply = b.direction === "SUPPLY_KG";
  const zone = b.zone.find((z) => z.icao === (supply ? destination.icao : origin.icao));
  if (!zone) return null;
  const other = supply ? origin : destination;
  const goal = n(b.goal);
  const remaining = goal - n(b.delivered) - n(b.reserved);
  const units = supply ? n(load.cargoKg) : n(load.passengers);
  const min = supply
    ? Math.min(n(b.rules.min_load_kg), n(b.rules.min_load_pct) * n(load.capacityKg))
    : Math.min(n(b.rules.min_load_pax), Math.ceil(n(b.rules.min_load_pct) * n(load.seats)));
  const blocked = (reason: string): AirliftHint => ({ state: "blocked", zone, reason });
  if (b.goal_reached_at) return blocked("GOAL_REACHED");
  if (Date.now() >= new Date(b.deadline_at).getTime()) return blocked("DEADLINE");
  if (opts.ferry) return blocked("FERRY");
  if (!opts.acars) return blocked("NOT_ACARS");
  if (gcNm(b.epi_lat, b.epi_lon, other.lat, other.lon) <= n(b.zone_radius_nm)) return blocked("INSIDE_ZONE");
  if (gcNm(origin.lat, origin.lon, destination.lat, destination.lon) < n(b.min_nm)) return blocked("TOO_SHORT");
  if (units <= 0 || units < min) return blocked("LOAD_TOO_SMALL");
  if (remaining <= 0) return blocked("GOAL_RESERVED");
  const raw = units * n(zone.credit_factor);
  const credit = Math.min(raw, n(b.rules.reservation_pct) * goal, remaining);
  return { state: "enlist", zone, credit, capped: credit < raw };
}
