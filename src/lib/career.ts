import { queryOptions } from "@tanstack/react-query";
import { getMyPilotCareer } from "./pilot.functions";

/**
 * Krok 1 przed 1.0 (docs/sql/0128): airframe logbook, pilot career card and arrival landing note.
 * Grades are frozen server-side at settlement from operating_rules / economy_config thresholds.
 */
export type LandingGrade = "BUTTER" | "SMOOTH" | "NORMAL" | "HARD";
export type GradeCounts = { butter: number; smooth: number; normal: number; hard: number };

export type AircraftHistoryFlight = {
  flight_number: string | null; origin: string; destination: string; completed_at: string;
  minutes: number; distance_nm: number; landing_vs: number | null; grade: LandingGrade | null;
};
/** Returned inside aircraft_finance.history: no extra request from the details modal. */
export type AircraftHistory = {
  /** Whole airframe, every owner: anonymous totals only. */
  since_new: { hours: number; landings: number; acars_landings: number; best_vs: number | null; avg_vs: number | null; countries: number };
  /** Current owner only, since acquisition. */
  in_fleet: { since: string | null; flights: number; hours: number; distance_nm: number; best_vs: number | null; avg_vs: number | null };
  grades: GradeCounts;
  recent: AircraftHistoryFlight[];
};

export type PilotCareer = {
  flights: number; acars_flights: number; hours: number; distance_nm: number; countries: number; airports: number;
  avg_vs: number | null; best_vs: number | null; grades: GradeCounts;
  favourite_type: { id: string; name: string; hours: number } | null;
  longest_leg: { origin: string; destination: string; distance_nm: number } | null;
  last: { flight_id: string; flight_number: string | null; origin: string; destination: string; landing_vs: number | null; grade: LandingGrade | null; completed_at: string } | null;
};

export const GRADE_META: Record<LandingGrade, { label: string; icon: string; text: string; bar: string }> = {
  BUTTER: { label: "Butter", icon: "🧈", text: "text-amber", bar: "bg-amber" },
  SMOOTH: { label: "Smooth", icon: "✓", text: "text-primary", bar: "bg-primary" },
  NORMAL: { label: "Normal", icon: "·", text: "text-muted-foreground", bar: "bg-muted-foreground/60" },
  HARD: { label: "Hard", icon: "!", text: "text-destructive", bar: "bg-destructive" },
};
export const GRADE_ORDER: LandingGrade[] = ["BUTTER", "SMOOTH", "NORMAL", "HARD"];

const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

/** Share of each grade in whole percent (rounded); empty when no graded landing exists. */
export function gradeShares(c: GradeCounts | null | undefined): { grade: LandingGrade; count: number; pct: number }[] {
  if (!c) return [];
  const counts = GRADE_ORDER.map(grade => ({ grade, count: num(c[grade.toLowerCase() as keyof GradeCounts]) }));
  const total = counts.reduce((s, x) => s + x.count, 0);
  if (total <= 0) return [];
  return counts.map(x => ({ ...x, pct: Math.round((x.count / total) * 100) }));
}

export function formatVs(v: number | null | undefined): string {
  return v === null || v === undefined || !Number.isFinite(Number(v)) ? "—" : `${Math.round(Number(v))} fpm`;
}

/** Landing note for the arrival toast: only when the career's last flight is exactly the flight that arrived. */
export function landingNote(career: PilotCareer | null | undefined, flightId: string): string | null {
  const last = career?.last;
  if (!last || last.flight_id !== flightId || !last.grade || last.landing_vs === null) return null;
  const meta = GRADE_META[last.grade];
  return meta ? `${meta.icon} ${meta.label} · ${Math.round(Number(last.landing_vs))} fpm` : null;
}

/** /profile only. Long cache, no polling, no focus refetch; refreshed once per observed arrival. */
export const pilotCareerQuery = queryOptions({
  queryKey: ["pilot-career"],
  queryFn: () => getMyPilotCareer(),
  staleTime: 30 * 60_000,
  gcTime: 60 * 60_000,
  refetchOnWindowFocus: false,
  refetchInterval: false,
});
