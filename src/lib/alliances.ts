/**
 * CR-81 (docs/sql/0174): player alliances — no SC ever flows through them in stage 1.
 * Formatting, validation mirrors and RPC calls only; every rule (limits, cooldowns, one base per airport) is decided in SQL.
 * Cache policy: one slim jsonb per screen, long staleTime, no refetch on focus, no polling (invalidate after the player's own actions).
 */
import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

/** Open to everyone since the go-live (CR-132): goes together with economy_config.alliances_enabled = 'true'. Set both back to
 *  hide the feature; then only admins and airlines with a pending invite / notice see the link. */
export const ALLIANCES_NAV_PUBLIC = true;

export type AllianceMemberRow = {
  company_id: string | null; name: string; icao_code: string; home_base_icao: string; role: "LEAD" | "MEMBER";
  joined_at: string; points: number; flights: number; counted: boolean;
};
export type AllianceTrophy = { season: string; season_name: string; place: number; points: number };
export type AllianceDetail = {
  id: string; name: string; tag: string; created_at: string; mine: boolean; members: AllianceMemberRow[];
  cup: { season_code: string | null; season_name: string | null; ends_at: string | null; rank: number | null; points: number | null; flights: number | null; members_counted: number | null };
  trophies: AllianceTrophy[];
} | null;
export type AllianceInvite = { id: string; alliance_id: string; name: string; tag: string; created_at: string; members: number; conflicts: string[] };
export type MyAlliance =
  | { enabled: false }
  | { enabled: true; no_airline: true }
  | { enabled: true; eligible: boolean; cooldown_until: string | null; notice: string | null; max_members: number; alliance_id?: string; role?: "LEAD" | "MEMBER"; invites?: AllianceInvite[] };
export type DirectoryRow = { id: string; name: string; tag: string; points: number; rank: number | null; members: number };
export type DirectoryPage = { season: string | null; rows: DirectoryRow[]; limit: number };

export const allianceMineKey = ["alliance-mine"] as const;
export const allianceKey = (id: string) => ["alliance", id] as const;
export const allianceDirectoryKey = ["alliance-directory"] as const;
export const allianceAdminKey = ["admin-alliances"] as const;

const LONG = { staleTime: 10 * 60_000, refetchOnWindowFocus: false, refetchOnReconnect: false, refetchInterval: false } as const;

async function call<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
  const r = await supabase.rpc(fn as never, (args ?? {}) as never);
  if (r.error) throw r.error;
  return r.data as unknown as T;
}

export const myAllianceQuery = queryOptions({ queryKey: allianceMineKey, queryFn: () => call<MyAlliance>("get_my_alliance"), ...LONG });
export const allianceQuery = (id: string | null | undefined) => queryOptions({
  queryKey: allianceKey(id ?? ""), queryFn: () => call<AllianceDetail>("get_alliance", { p_id: id }), enabled: !!id, ...LONG,
});
/** Keyset pages of 20 on (points DESC, id); the cursor is the last row's (points, id). */
export const allianceDirectoryQuery = infiniteQueryOptions({
  queryKey: allianceDirectoryKey,
  queryFn: ({ pageParam }) => call<DirectoryPage>("alliance_directory", { p_after_points: pageParam?.points ?? null, p_after_id: pageParam?.id ?? null, p_limit: 20 }),
  initialPageParam: null as { points: number; id: string } | null,
  getNextPageParam: (last: DirectoryPage) => {
    const tail = last.rows[last.rows.length - 1];
    return tail && last.rows.length >= last.limit ? { points: tail.points, id: tail.id } : undefined;
  },
  ...LONG, staleTime: 15 * 60_000,
});

export const createAlliance = (name: string, tag: string) => call<string>("alliance_create", { p_name: name, p_tag: tag });
export const inviteByIcao = (icao: string) => call<string>("alliance_invite_by_icao", { p_icao: icao });
export const respondToInvite = (id: string, accept: boolean) => call<{ ok: boolean; accepted?: boolean; reason?: string }>("alliance_respond", { p_invite: id, p_accept: accept });
export const leaveAlliance = () => call<{ ok: boolean; result: "LEFT" | "DISBANDED" }>("alliance_leave");
export const kickMember = (company: string, reason: string) => call("alliance_kick", { p_company: company, p_reason: reason });
export const transferLead = (company: string) => call("alliance_transfer_lead", { p_company: company });
export const disbandAlliance = (confirm: string) => call("alliance_disband", { p_confirm: confirm });
export const markNoticeSeen = () => call("alliance_notice_seen");

export type AdminAllianceOverview = { enabled: boolean; beta_users: number; alliances: { id: string; name: string; tag: string; created_at: string; members: number }[] };
export const fetchAdminAlliances = () => call<AdminAllianceOverview>("admin_alliance_overview");
export const adminBetaSet = (user: string, on: boolean) => call("admin_alliance_beta_set", { p_user: user, p_on: on });
export const adminDisband = (id: string, reason: string) => call("admin_alliance_disband", { p_alliance: id, p_reason: reason });
export const adminKick = (company: string, reason: string) => call("admin_alliance_kick", { p_company: company, p_reason: reason });

// ---- pure helpers (mirrors of the SQL rules, for instant form feedback only) ----
export const normalizeTag = (v: string) => v.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 4);
export function validateAllianceForm(name: string, tag: string): string | null {
  const n = name.trim();
  if (n.length < 3 || n.length > 32) return "Name must be 3 to 32 characters.";
  if (!/^[A-Z0-9]{2,4}$/.test(tag)) return "Tag must be 2 to 4 letters or digits.";
  return null;
}
export function cooldownLabel(until: string | null | undefined, now: number = Date.now()): string | null {
  if (!until) return null;
  const t = new Date(until).getTime();
  if (!Number.isFinite(t) || t <= now) return null;
  const days = Math.ceil((t - now) / 86_400_000);
  return `You can found or join an alliance again in ${days} day${days === 1 ? "" : "s"}.`;
}
/** AppShell link: public after go-live; before that only admins and airlines with a pending invite or a notice. */
export function showAllianceNav(opts: { isAdmin?: boolean | null | undefined; pending?: number | null | undefined; notice?: string | null | undefined }): boolean {
  return ALLIANCES_NAV_PUBLIC || !!opts.isAdmin || (opts.pending ?? 0) > 0 || !!opts.notice;
}
export const allianceDot = (pending?: number | null, notice?: string | null): number => (pending ?? 0) + (notice ? 1 : 0);
/** Reads the CR-81 columns already loaded with the company row (no new request, no generated-types change needed). */
export function allianceColumns(company: unknown): { pending: number; notice: string | null } {
  const c = (company ?? {}) as { alliance_pending?: number | null; alliance_notice?: string | null };
  return { pending: c.alliance_pending ?? 0, notice: c.alliance_notice ?? null };
}
export const fmtPoints = (v: number | null | undefined) => (v == null ? "—" : Number(v).toLocaleString("en-US", { maximumFractionDigits: 1 }));
export const roleLabel = (r: "LEAD" | "MEMBER") => (r === "LEAD" ? "Lead" : "Member");

// ---- CR-81b: wymiana załóg (0175) ------------------------------------------------------------------------------------------------
export type CrewAircraft = {
  id: string; registration: string; location_icao: string; status: string; company_name: string; company_icao: string;
  commission_pct: number; model: string; tier: number; pax: number; range_nm: number; rated: boolean; blocker: string | null;
};
export type CrewFlight = { id: string; flight_number: string | null; status: string; origin_icao: string; destination_icao: string; commission_pct: number | null; created_at: string };
export type CrewFleet =
  | { member: false }
  | { member: true; my_crew_enabled: boolean; my_commission_pct: number; max_commission_pct: number; aircraft: CrewAircraft[]; flights: CrewFlight[] };
export const allianceCrewKey = ["alliance-crew"] as const;
/** Jedna smukła odpowiedź (≤100 samolotów, ≤10 lotów); ładowana dopiero po otwarciu panelu, bez pollingu. */
export const allianceCrewQuery = (enabled: boolean) => queryOptions({ queryKey: allianceCrewKey, queryFn: () => call<CrewFleet>("alliance_crew_fleet"), enabled, ...LONG });
export const setAllianceCrew = (enabled: boolean, pct: number) => call("set_alliance_crew", { p_enabled: enabled, p_pct: pct });
export type CrewQuote = { net?: number; pilot_share: number; commission_pct: number; operating_costs: number; [k: string]: unknown };
export const crewQuote = (aircraft: string, dest: string) => call<CrewQuote>("alliance_flight_action", { p_action: "quote", p_aircraft: aircraft, p_destination: dest });
export const crewDispatch = (aircraft: string, dest: string, flightNumber: string) =>
  call<{ flight_id: string }>("alliance_flight_action", { p_action: "dispatch", p_aircraft: aircraft, p_destination: dest, p_flight_number: flightNumber });
export const crewFlightAction = (action: "start" | "settle" | "cancel", flight: string) => call("alliance_flight_action", { p_action: action, p_flight: flight });
/** Walidacja prowizji po stronie UI (serwer i tak egzekwuje zakres z economy_config). */
export function validateCommission(raw: string, max: number): number | null {
  const v = Number(raw.replace(",", "."));
  return Number.isFinite(v) && v >= 0 && v <= max ? Math.round(v * 100) / 100 : null;
}
export const crewActive = (s: string) => !["COMPLETED", "CANCELLED", "FAILED"].includes(s);
