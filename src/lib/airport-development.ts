/**
 * CR-65 (docs/sql/0155): airport development earned by traffic + Airport Special Ops.
 * Formatting and RPC reads only — progress, levels and ops are decided in SQL (SECURITY DEFINER).
 * No polling anywhere: the level changes once a day (03:15 UTC tick), ops are rare.
 */
import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { CoopBoardRow } from "./coop";

export type AirportDevCard = {
  icao: string;
  enabled: boolean;
  level: number;
  max_level: number;
  progress_pct: number;
  target_pax: number;
  target_cargo_kg: number;
  moved_pax: number;
  moved_cargo_kg: number;
  airlines: number;
  level_since: string | null;
  frozen: boolean;
  next_tick_at: string;
  ops_min_level: number;
  fbo_l2_min_level: number;
  /** CR-70: share of the bar this airline already credited today (UTC), null when the caller owns no airline. */
  my_today_pct?: number | null;
  /** CR-70: daily cap per airline in % of the bar (economy_config airport_dev_owner_daily_pct). */
  cap_pct?: number;
  special_ops: { id: string; dest_icao: string; expires_at: string } | null;
};

export type SpecialOpsMapRow = {
  id: string;
  origin_icao: string;
  dest_icao: string;
  origin_lat: number;
  origin_lon: number;
  dest_lat: number;
  dest_lon: number;
  tier: number;
  open_shipments: number;
};

export type SpecialOpsContract = {
  id: string;
  status: "AVAILABLE" | "RESERVED" | "IN_FLIGHT" | "DELIVERED" | "DESTROYED" | "EXPIRED";
  current_icao: string;
  remaining_nm: number;
  legs_count: number;
  cargo_condition: "INTACT" | "DAMAGED" | "DESTROYED";
};

export type SpecialOpsDetail = {
  id: string;
  origin_icao: string;
  dest_icao: string;
  origin_name: string | null;
  dest_name: string | null;
  origin_level: number;
  tier: number;
  reference_type: string | null;
  distance_nm: number;
  cargo_kg: number;
  shipments: number;
  reward_each: number;
  status: "ACTIVE" | "CLOSED";
  created_at: string;
  expires_at: string;
  min_runway_ft: number | null;
  contracts: SpecialOpsContract[];
};

/** PostgREST "function not found" (0155 not deployed yet): the UI simply shows nothing. */
const missingFn = (e: { code?: string; message?: string }) =>
  e.code === "PGRST202" || e.code === "42883" || /could not find the function/i.test(e.message ?? "");

export const airportDevQuery = (icao: string | null) =>
  queryOptions({
    queryKey: ["airport-dev", icao],
    enabled: !!icao,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("airport_development_card" as never, { p_icao: icao } as never);
      if (error) {
        if (missingFn(error)) return null;
        throw new Error(error.message);
      }
      return data as unknown as AirportDevCard;
    },
    staleTime: 6 * 3_600_000,
    gcTime: 6 * 3_600_000,
    refetchInterval: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

export const specialOpsMapQuery = queryOptions({
  queryKey: ["special-ops-map"],
  queryFn: async () => {
    const { data, error } = await supabase.rpc("special_ops_map" as never);
    if (error) {
      if (missingFn(error)) return [] as SpecialOpsMapRow[];
      throw new Error(error.message);
    }
    return (data ?? []) as unknown as SpecialOpsMapRow[];
  },
  staleTime: 15 * 60_000,
  gcTime: 30 * 60_000,
  refetchInterval: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
});

export const specialOpsDetailQuery = (id: string | null) =>
  queryOptions({
    queryKey: ["special-ops-detail", id],
    enabled: !!id,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("special_ops_detail" as never, { p_id: id } as never);
      if (error) throw new Error(error.message);
      return data as unknown as SpecialOpsDetail | null;
    },
    staleTime: 5 * 60_000,
    refetchInterval: false,
    refetchOnWindowFocus: false,
  });

/** CR-107 (docs/sql/0205): one Airport Special Op with its live shipments in the relay-board shape. */
export type SpecialOpsBoardRow = Omit<SpecialOpsDetail, "status" | "created_at" | "contracts"> & {
  delivered: number;
  contracts: CoopBoardRow[];
};

/** One read (<= 60 ops) for the Missions tab and its counter. null before 0205 is deployed: the tab stays hidden. */
export const specialOpsBoardQuery = queryOptions({
  queryKey: ["special-ops-board"],
  queryFn: async () => {
    const { data, error } = await supabase.rpc("get_special_ops_board" as never);
    if (error) {
      if (missingFn(error)) return null;
      throw new Error(error.message);
    }
    return (data ?? []) as unknown as SpecialOpsBoardRow[];
  },
  staleTime: 10 * 60_000,
  gcTime: 30 * 60_000,
  refetchInterval: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
});

/** Shipments this airline can reserve now: free ones, plus those waiting for its own first refusal. */
export const opsOpenShipments = (op: Pick<SpecialOpsBoardRow, "contracts">) =>
  op.contracts.filter((c) => c.state === "AVAILABLE" || (c.state === "ROFR" && c.rofr_mine));

/** "L3" — level 1 is the starting state of every airport. */
export const devLevelLabel = (level: number | null | undefined) => `L${Math.max(1, Math.round(level ?? 1))}`;

/** Level-ups happen only in the daily server tick (03:15 UTC, docs/sql/0155): local clock time of the next one. */
export function devLevelUpAt(nextTickAt?: string | null, now = new Date()) {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 3, 15);
  const at = nextTickAt && Date.parse(nextTickAt) > now.getTime() ? Date.parse(nextTickAt) : today > now.getTime() ? today : today + 86_400_000;
  return new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}

/** One-line progress: "L2 · 45 % to L3", "L5 · max", "L1" when the system is off. */
export function devProgressLabel(c: Pick<AirportDevCard, "enabled" | "level" | "max_level" | "progress_pct" | "frozen"> & { next_tick_at?: string }) {
  if (!c.enabled) return devLevelLabel(c.level);
  if (c.frozen) return `${devLevelLabel(c.level)} · on hold`;
  if (c.level >= c.max_level) return `${devLevelLabel(c.level)} · max`;
  if (c.progress_pct >= 100) return `${devLevelLabel(c.level)} · bar full, ${devLevelLabel(c.level + 1)} at ${devLevelUpAt(c.next_tick_at)}`;
  return `${devLevelLabel(c.level)} · ${Math.floor(c.progress_pct)} % to ${devLevelLabel(c.level + 1)}`;
}

/**
 * CR-70: what is left of the airline's daily cap at this airport, in rough terms. The same share of the bar can be spent on
 * passengers only (room x passenger target) or on cargo only (room x cargo target); ACARS flights count in full.
 */
export function devCapRoom(c: Pick<AirportDevCard, "my_today_pct" | "cap_pct" | "target_pax" | "target_cargo_kg">) {
  if (c.my_today_pct == null || c.cap_pct == null) return null;
  const used = Math.max(0, c.my_today_pct);
  const roomPct = Math.max(0, Math.round((c.cap_pct - used) * 10) / 10);
  const share = roomPct / 100;
  return {
    used,
    cap: c.cap_pct,
    roomPct,
    full: roomPct <= 0,
    pax: Math.floor(share * c.target_pax),
    kg: Math.floor(share * c.target_cargo_kg),
  };
}

/** Shipments that can still be taken (AVAILABLE) or are on their way (RESERVED / IN_FLIGHT). */
export function opsShipmentsSummary(contracts: Pick<SpecialOpsContract, "status">[]) {
  const open = contracts.filter((c) => c.status === "AVAILABLE").length;
  const moving = contracts.filter((c) => c.status === "RESERVED" || c.status === "IN_FLIGHT").length;
  const delivered = contracts.filter((c) => c.status === "DELIVERED").length;
  return { open, moving, delivered, total: contracts.length };
}

/** "3 d 4 h" / "5 h" / "expired". */
export function timeLeft(iso: string, now = Date.now()) {
  const ms = new Date(iso).getTime() - now;
  if (!Number.isFinite(ms) || ms <= 0) return "expired";
  const h = Math.floor(ms / 3_600_000);
  return h >= 24 ? `${Math.floor(h / 24)} d ${h % 24} h` : `${Math.max(1, h)} h`;
}

// ---- admin (docs/sql/0155 §8; every call checks is_admin() in SQL) ------------------------------------------------------------------
export type AdminAirportDevRow = {
  icao: string;
  name: string;
  size: number;
  level: number;
  progress: number;
  frozen: boolean;
  frozen_reason: string | null;
  last_traffic_at: string | null;
  ops_cooldown_until: string | null;
  owners_30d: number;
  top_owner_share: number | null;
  active_op: boolean;
};
export type AdminAirportDevOwner = {
  owner_id: string;
  airlines: string | null;
  flights: number;
  credit: number;
  raw: number;
  pax: number;
  cargo_kg: number;
  voided: number;
};
export const airportDevAdminKey = ["admin-airport-dev"] as const;

async function call(fn: string, args?: Record<string, unknown>) {
  const r = await supabase.rpc(fn as never, (args ?? {}) as never);
  if (r.error) throw r.error;
  return r.data as unknown;
}
export const fetchAirportDevPage = (cursor: AdminAirportDevRow | null) =>
  call("admin_airport_dev_list", {
    p_cursor_level: cursor?.level ?? null,
    p_cursor_progress: cursor?.progress ?? null,
    p_cursor_icao: cursor?.icao ?? null,
    p_limit: 20,
  }) as Promise<AdminAirportDevRow[]>;
export const fetchAirportDevOwners = (icao: string) =>
  call("admin_airport_dev_owners", { p_icao: icao }) as Promise<AdminAirportDevOwner[]>;
export const freezeAirportDev = (icao: string, frozen: boolean, reason: string) =>
  call("admin_airport_dev_freeze", { p_icao: icao, p_frozen: frozen, p_reason: reason });
export const setAirportDevLevel = (icao: string, level: number, reason: string) =>
  call("admin_airport_dev_set", { p_icao: icao, p_level: level, p_reason: reason });
export const runAirportDevTick = () => call("admin_airport_dev_tick") as Promise<Record<string, unknown>>;

// ---- CR-74 (docs/sql/0167): Dashboard Home base panel ------------------------------------------------------------------------------
export type MyBaseDev = { icao: string; level: number; progress_pct: number; frozen: boolean; my_today_pct: number; target_pax: number; target_cargo_kg: number };
export type MyBasesDev = { enabled: boolean; max_level: number; cap_pct: number; day: string; airports: MyBaseDev[] };

/**
 * One read for the home base + both Satellite FBOs (<= 3 airports, ~0.4 KB). No polling: the panel refreshes after the player's
 * own landing (dashboardRefreshKeys) or on its Refresh button. null before 0167 is on PROD: the panel then shows ICAO + T only.
 */
export const myBasesDevQuery = (companyId: string) =>
  queryOptions({
    queryKey: ["my-bases-dev", companyId],
    enabled: !!companyId,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("my_bases_development" as never, { p_company: companyId } as never);
      if (error) {
        if (missingFn(error)) return null;
        throw new Error(error.message);
      }
      return data as unknown as MyBasesDev;
    },
    staleTime: 30 * 60_000,
    gcTime: 6 * 3_600_000,
    refetchInterval: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

/** Today's share of the daily cap. After 00:00 UTC a cached value from yesterday is shown as 0 (no timer, no refetch). */
export function myBaseToday(d: MyBasesDev, row: MyBaseDev | undefined, now = new Date()) {
  const same = d.day === now.toISOString().slice(0, 10);
  const used = same ? Math.max(0, row?.my_today_pct ?? 0) : 0;
  const roomPct = Math.max(0, Math.round((d.cap_pct - used) * 10) / 10);
  const pax = Math.floor((roomPct / 100) * (row?.target_pax ?? 0));
  const kg = Math.floor((roomPct / 100) * (row?.target_cargo_kg ?? 0));
  return { used, cap: d.cap_pct, full: used >= d.cap_pct, segments: Math.min(10, Math.round((used / Math.max(d.cap_pct, 0.1)) * 10)), roomPct, pax, kg };
}

/** "5 h 36 min" until the next 00:00 UTC. */
export function untilUtcMidnight(now = new Date()) {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  const m = Math.max(1, Math.ceil((next - now.getTime()) / 60_000));
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
}
