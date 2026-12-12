/**
 * CR-60 (docs/sql/0146): PIREP audit — labels and the Admin queue read.
 * Formatting only: what is flagged / cancelled is decided in SQL (acars_pirep), money moves only in
 * admin_pirep_review_action. Never recompute settlements here.
 */
import { supabase } from "@/integrations/supabase/client";

export type PirepReviewScope = "open" | "all";
export type PirepReviewAction = "DISMISS" | "CLAWBACK" | "OVERRIDE" | "CONFIRM";
export type PirepReviewState = "OPEN" | "DISMISSED" | "CLAWED_BACK" | "OVERRIDDEN" | "CONFIRMED";

export type PirepEvidence = {
  actual_burn_gal?: number;
  pirep_fuel_used_gal?: number;
  server_burn_gal?: number;
  tank_burn_gal?: number;
  flight_time_hours?: number;
  catalogue_burn_gph?: number;
  threshold_gal?: number;
  tracked_distance_nm?: number;
  route_distance_nm?: number;
  resumed?: boolean;
  gps_speed_violations?: number;
  open_low_burn_flags?: number;
  hard_reason?: string;
  /** TIME_ACCELERATION_DETECTED at PIREP */
  distance_nm?: number;
  real_hours?: number;
  limit_kt?: number;
};

export type PirepReviewRow = {
  flight_id: string;
  flight_number: string;
  status: string;
  kind: "FLAGGED" | "CANCELLED";
  state: PirepReviewState;
  codes: string[];
  flagged_at: string;
  origin_icao: string;
  destination_icao: string;
  departed_at: string | null;
  completed_at: string | null;
  company_name: string;
  company_icao: string | null;
  pilot_callsign: string | null;
  pilot_mode: string | null;
  cancellation_reason: string | null;
  tracking_evidence: PirepEvidence;
  tracked_distance_nm: number | null;
  distance_nm: number | null;
  settled_revenue: number | null;
  settled_net: number | null;
  estimate_net: number | null;
  reviewed_at: string | null;
  note: string | null;
  amount: number | null;
  details: { revenue_clawed?: number; pilot_returned?: number; pilot_shortfall?: number } | null;
};

export const PIREP_PAGE_SIZE = 30;

export const pirepReviewKey = (scope: PirepReviewScope) => ["admin-pirep-review", scope] as const;

/** One keyset page of the review queue (server caps it at 50 rows; we ask for 30). */
export async function fetchPirepReviewPage(scope: PirepReviewScope, cursor: { at: string; id: string } | null): Promise<PirepReviewRow[]> {
  const r = await supabase.rpc("admin_pirep_review_list" as never, {
    p_scope: scope,
    p_before_at: cursor?.at ?? null,
    p_before_id: cursor?.id ?? null,
    p_limit: PIREP_PAGE_SIZE,
  } as never);
  if (r.error) throw r.error;
  return (r.data ?? []) as unknown as PirepReviewRow[];
}

export async function runPirepReviewAction(flightId: string, action: PirepReviewAction, note: string) {
  const r = await supabase.rpc("admin_pirep_review_action" as never, { p_flight: flightId, p_action: action, p_note: note || null } as never);
  if (r.error) throw r.error;
  return r.data as unknown as { ok: boolean; already?: boolean; state: PirepReviewState; amount: number | null };
}

const CODE_LABEL: Record<string, string> = {
  LOW_FUEL_BURN: "Low fuel burn",
  LOW_FUEL_BURN_AFTER_RESUME: "Low fuel burn after resume",
  ILLEGAL_REFUEL_IN_FLIGHT: "Refuel in flight",
  INSUFFICIENT_DEPARTURE_FUEL: "Departure fuel below minimum",
  TELEMETRY_GAP_EXCEEDED: "Telemetry gap / jump",
  TIME_ACCELERATION_DETECTED: "GPS speed over limit",
};
export const pirepCodeLabel = (code: string) => CODE_LABEL[code] ?? code;

const REASON_LABEL: Record<string, string> = {
  IMPLAUSIBLE_LOW_FUEL_BURN: "implausibly low fuel burn",
  TIME_ACCELERATION_DETECTED: "time acceleration (average speed over limit)",
};
/** Player-facing text for telemetry.cancellation_reason (ACARS validation cancels only). */
export const cancellationReasonLabel = (reason: string | null | undefined) =>
  reason ? REASON_LABEL[reason] ?? reason.toLowerCase().replace(/_/g, " ") : null;

const HARD_LABEL: Record<string, string> = {
  GPS_SPEED_EVIDENCE: "GPS speed / jump evidence",
  REFUEL_IN_FLIGHT: "fuel added in flight",
  NO_TRACKED_DISTANCE: "no tracked GPS distance",
  REPEATED_LOW_BURN: "repeated low burn (open flags)",
};
export const hardReasonLabel = (reason: string | undefined) => (reason ? HARD_LABEL[reason] ?? reason : null);

export const STATE_LABEL: Record<PirepReviewState, string> = {
  OPEN: "Open",
  DISMISSED: "Dismissed",
  CLAWED_BACK: "Invalidated · clawed back",
  OVERRIDDEN: "Overridden · settled",
  CONFIRMED: "Cancellation confirmed",
};

/** "COMPLETED · Flagged" vs "CANCELLED" as in the spec; other statuses (DIVERTED) as they are. */
export function pirepStatusLabel(row: Pick<PirepReviewRow, "status" | "kind">) {
  if (row.status === "COMPLETED" && row.kind === "FLAGGED") return "COMPLETED · Flagged";
  if (row.status === "COMPLETED" && row.kind === "CANCELLED") return "COMPLETED · Override";
  return row.status;
}
