export type MaintenanceState = { reliability_pct?: number | null; hours_since_a_check?: number | null; hours_since_c_check?: number | null; hours_since_d_check?: number | null; maintenance_status?: string | null; last_hard_landing_fpm?: number | null };
export function reliabilityBand(pct: number) {
  return pct >= 90 ? "Optimal" : pct >= 70 ? "Good" : pct >= 50 ? "Worn" : "Critical";
}
export const maintenanceStatusLabel: Record<string, string> = { OPERATIONAL: "Operational", MINOR_DEFECT: "Minor defect", MAJOR_DEFECT: "Major defect · ferry only", AOG: "AOG · grounded" };
export function dispatchMaintenanceBlock(status: string | null | undefined) {
  if (status === "AOG") return "Aircraft is AOG — repair it with a check or a Fly-in Mechanic before dispatch.";
  if (status === "MAJOR_DEFECT") return "Major defect — only an empty ferry flight to a maintenance airport is allowed.";
  return null;
}
export function landingMaintenanceNote(fpm: number, rental: boolean) {
  const a = Math.abs(fpm);
  if (rental) return a > 900 ? "Severe landing: Spot Rental deposit forfeited." : a > 600 ? "Hard landing: +25% Spot Rental surcharge." : "Gear and airframe within limits.";
  return a > 900 ? "Severe landing: −15 reliability, aircraft grounded (AOG)." : a > 600 ? "Hard landing: −5 reliability, gear inspection (minor defect)." : a > 300 ? "Firm landing: −1 reliability." : "Gear and airframe within limits.";
}

// CR-53 · Dashboard "MRO · CHECK DUE" tag. Pure functions over data the Dashboard already caches (["fleet-overview"],
// ["economy"], ["operational-board", company]); the same rules as public.maintenance_plan (docs/sql/0137), which prices
// the check only when the tag is opened.
export type CheckKind = "A" | "C" | "D";
export type MaintenanceDueConfig = { interval: Record<CheckKind, number>; warnHours: number; warnPct: number };
export type MaintenanceDueAircraft = {
  id: string; registration: string; typeLabel: string; ownership: string; status: string; location_icao: string;
  nextIcao: string | null; kind: CheckKind; remaining: number; remainingAfterLeg: number; legHours: number;
  defect: string | null; tone: "amber" | "red";
};
type DueRow = MaintenanceState & {
  id: string; company_id: string; registration: string; ownership: string; status: string; location_icao: string;
  returned_at?: string | null; type?: { id?: string | null; manufacturer?: string | null; model?: string | null } | null;
};
type Leg = { aircraft_id: string; destination_icao: string; estimated_minutes?: number | null; status: string };

const num = (v: unknown, fallback: number) => { const n = Number(v); return Number.isFinite(n) && v !== null && v !== "" ? n : fallback; };

export function maintenanceDueConfig(economy: Record<string, unknown> | undefined): MaintenanceDueConfig {
  const e = economy ?? {};
  return {
    interval: { A: num(e["maintenance_a_check_interval_hours"], 100), C: num(e["maintenance_c_check_interval_hours"], 600), D: num(e["maintenance_d_check_interval_hours"], 2400) },
    warnHours: num(e["maintenance_due_warn_hours"], 5),
    warnPct: num(e["maintenance_due_warn_pct"], 0.05),
  };
}

/** Warning window per check: max(warnHours, warnPct × interval) → A 5 / C 30 / D 120 FH with the defaults. */
export function warnWindow(cfg: MaintenanceDueConfig, kind: CheckKind) {
  return Math.max(cfg.warnHours, cfg.interval[kind] * cfg.warnPct);
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * Airline aircraft (leased + owned, never Spot Rental) whose next scheduled check falls inside the warning window,
 * counted after the leg in progress (counters only grow at settlement), plus any aircraft with an open defect / AOG.
 * The highest check wins (D resets C and A, C resets A). Red = overdue, AOG or major defect; sorted most urgent first.
 */
export function maintenanceDue(fleet: DueRow[], companyId: string | null | undefined, cfg: MaintenanceDueConfig, legs: Leg[] = []): MaintenanceDueAircraft[] {
  if (!companyId) return [];
  const active = new Map<string, Leg>();
  for (const l of legs) if ((l.status === "DISPATCHED" || l.status === "EN_ROUTE") && !active.has(l.aircraft_id)) active.set(l.aircraft_id, l);
  const out: MaintenanceDueAircraft[] = [];
  for (const f of fleet) {
    if (f.company_id !== companyId || f.returned_at || f.ownership === "RENTAL") continue;
    const leg = active.get(f.id);
    const legHours = leg ? Math.max(0, Number(leg.estimated_minutes ?? 0) / 60) : 0;
    const rem: Record<CheckKind, number> = {
      A: cfg.interval.A - Number(f.hours_since_a_check ?? 0),
      C: cfg.interval.C - Number(f.hours_since_c_check ?? 0),
      D: cfg.interval.D - Number(f.hours_since_d_check ?? 0),
    };
    const status = f.maintenance_status ?? "OPERATIONAL";
    const kind = (["D", "C", "A"] as const).find((k) => rem[k] - legHours <= warnWindow(cfg, k)) ?? (status !== "OPERATIONAL" ? "A" : null);
    if (!kind) continue;
    const after = rem[kind] - legHours;
    const defect = status !== "OPERATIONAL" ? status : null;
    out.push({
      id: f.id, registration: f.registration, typeLabel: f.type?.id ?? f.type?.model ?? "", ownership: f.ownership, status: f.status,
      location_icao: f.location_icao, nextIcao: leg?.destination_icao ?? null, kind, remaining: round1(rem[kind]),
      remainingAfterLeg: round1(after), legHours: round1(legHours), defect,
      tone: after <= 0 || defect === "AOG" || defect === "MAJOR_DEFECT" ? "red" : "amber",
    });
  }
  return out.sort((a, b) => (a.tone === b.tone ? 0 : a.tone === "red" ? -1 : 1) || a.remainingAfterLeg - b.remainingAfterLeg);
}

/** Short line for the tag and the fleet card: "C-check in 3.2 FH", "A-check overdue 4 FH", "AOG · A-check". */
export function dueLabel(d: MaintenanceDueAircraft) {
  if (d.defect === "AOG" || d.defect === "MAJOR_DEFECT") return `${d.defect === "AOG" ? "AOG" : "Major defect"} · ${d.kind}-check`;
  const h = d.remainingAfterLeg;
  return h <= 0 ? `${d.kind}-check overdue ${Math.abs(h).toLocaleString("en-US")} FH` : `${d.kind}-check in ${h.toLocaleString("en-US")} FH${d.legHours > 0 ? " after landing" : ""}`;
}
