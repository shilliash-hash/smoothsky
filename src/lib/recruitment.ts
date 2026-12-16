import type { GradeCounts, LandingGrade } from "./career";
import type { HiringMode } from "./recruitment-rules";

/**
 * CR-58 Pilot Applications & Approval (docs/sql/0143).
 * Pilot status comes inside my_pilot_profile (["career"]) and the dots come from columns already loaded
 * (profiles.recruit_unseen via ensure_my_profile, companies.recruit_pending via companyQuery): no extra polling.
 * Owner lists are keyset-paginated RPCs (20 per page) fetched only when the panel is open.
 */
export type ApplicationStatus = "PENDING" | "ACCEPTED" | "REJECTED" | "WITHDRAWN" | "EXPIRED";
export type PilotContractMode = "ROSTER" | "FREELANCE";

export type HiringCompany = {
  company_id: string;
  name: string;
  icao_code: string;
  home_base_icao: string;
  roster_commission_pct: number;
  freelance_commission_pct: number;
  fleet_count: number;
  hiring_mode: HiringMode;
  my_application_id: string | null;
  my_application_status: ApplicationStatus | null;
  my_application_mode: PilotContractMode | null;
  flying_freelance: boolean;
};
export type MyApplication = {
  id: string;
  company_id: string;
  company_name: string;
  icao_code: string;
  mode: PilotContractMode;
  status: ApplicationStatus;
  owner_reply: string | null;
  created_at: string;
  decided_at: string | null;
};
export type MyFreelance = {
  company_id: string;
  name: string;
  icao_code: string;
  commission_pct: number;
  since: string;
};
export type MyDismissal = {
  company_name: string;
  icao_code: string;
  mode: PilotContractMode | null;
  reason: string | null;
  at: string;
};

export type ApplicationRow = {
  id: string;
  pilot_id: string;
  callsign: string | null;
  home_icao: string | null;
  mode: PilotContractMode;
  message: string | null;
  created_at: string;
  type_ratings: number[];
  hours: number;
  flights: number;
  graded: number;
  butter_smooth: number;
  hard: number;
  previously_dismissed: boolean;
  trail?: PilotTrail;
};
/** CR-76: deliberate cancels / abandons / invalidations of a pilot in the last 30 days, across airlines. */
export type PilotTrail = { days: number; cancel_airborne: number; abandon: number; invalidated: number };
export const trailTotal = (t?: PilotTrail | null): number =>
  t ? Number(t.cancel_airborne ?? 0) + Number(t.abandon ?? 0) + Number(t.invalidated ?? 0) : 0;

export type Cursor = { ts: string; id: string } | null;
export type CompanyApplicationsPage = { items: ApplicationRow[]; next: Cursor };

export type ApplicantFlight = {
  flight_id: string;
  completed_at: string;
  flight_number: string | null;
  origin: string;
  destination: string;
  aircraft_type: string | null;
  minutes: number;
  distance_nm: number;
  acars: boolean;
  landing_vs: number | null;
  grade: LandingGrade | null;
  airline: string | null;
};
export type ApplicantCard = {
  pilot_id: string;
  callsign: string | null;
  home_icao: string | null;
  type_ratings: number[];
  since: string;
  trail?: PilotTrail | null;
  summary: null | {
    flights: number;
    acars_flights: number;
    hours: number;
    distance_nm: number;
    avg_vs: number | null;
    best_vs: number | null;
    grades: GradeCounts;
    last_flight_at: string | null;
  };
  history_with_us:
    | null
    | {
        event: "JOINED" | "LEFT" | "DISMISSED" | "BAN_LIFTED" | "GRANDFATHERED" | "INFLUENCE_ON" | "INFLUENCE_OFF";
        mode: PilotContractMode | null;
        at: string;
      }[];
  recent: ApplicantFlight[];
  next: Cursor;
};
export type CompanyPilot = {
  pilot_id: string;
  callsign: string | null;
  home_icao: string | null;
  mode: PilotContractMode;
  since: string | null;
  flights_with_us: number;
  hard_with_us: number;
  /** CR-76: does this pilot's flying count towards the airline's reputation (owner opt-in, default off). */
  influence?: boolean;
  trail?: PilotTrail;
};
export type CompanyPilots = {
  pilots: CompanyPilot[];
  banned: { pilot_id: string; callsign: string | null; banned_at: string; reason: string | null }[];
};

export const HIRING_MODE_META: Record<HiringMode, { label: string; hint: string }> = {
  closed: {
    label: "Closed",
    hint: "No new applications. Current pilots stay until you dismiss them.",
  },
  approval: {
    label: "By approval",
    hint: "Pilots apply for Roster or Freelance; you accept or reject.",
  },
  open: {
    label: "Open",
    hint: "Anyone may fly freelance and Roster contracts are signed instantly.",
  },
};

export const STATUS_META: Record<ApplicationStatus, { label: string; className: string }> = {
  PENDING: { label: "Pending", className: "text-amber" },
  ACCEPTED: { label: "Accepted", className: "text-primary" },
  REJECTED: { label: "Rejected", className: "text-destructive" },
  WITHDRAWN: { label: "Withdrawn", className: "text-muted-foreground" },
  EXPIRED: { label: "Expired", className: "text-muted-foreground" },
};

/** Share of Butter + Smooth among graded (ACARS) landings, whole percent; null when nothing is graded. */
export function butterSmoothPct(butterSmooth: number, graded: number): number | null {
  const g = Number(graded),
    b = Number(butterSmooth);
  if (!Number.isFinite(g) || g <= 0 || !Number.isFinite(b)) return null;
  return Math.round((Math.min(Math.max(b, 0), g) / g) * 100);
}

/** What the airline list shows next to the Apply button for one airline. */
export function applyState(
  co: Pick<HiringCompany, "hiring_mode" | "my_application_status" | "flying_freelance">,
  hasRoster: boolean,
): "freelancing" | "pending" | "open" | "can_apply" | "roster_only_elsewhere" {
  if (co.flying_freelance && !hasRoster) return "freelancing";
  if (co.my_application_status === "PENDING") return "pending";
  if (hasRoster) return "roster_only_elsewhere";
  if (co.hiring_mode === "open") return "open";
  return "can_apply";
}

/**
 * Total for the red dot next to Profile: pilot decisions not yet seen + applications waiting for the owner
 * + (CR-76) pilots whose reputation influence was switched off automatically after a deliberate cancel.
 */
export function recruitmentDot(
  pilotUnseen: number | null | undefined,
  ownerPending: number | null | undefined,
  pilotAlerts?: number | null,
): number {
  const n = (v: number | null | undefined) => {
    const x = Number(v ?? 0);
    return Number.isFinite(x) ? Math.max(x, 0) : 0;
  };
  return n(pilotUnseen) + n(ownerPending) + n(pilotAlerts);
}
