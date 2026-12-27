import type { FunnelStep, FunnelStepId } from "./admin-funnel.functions";

export const FUNNEL_LABEL: Record<FunnelStepId, string> = {
  registered: "Registered",
  career: "Airline or pilot career",
  dispatch: "First dispatch",
  acars: "ACARS connected",
  pirep1: "1st PIREP",
  pirep2: "2nd PIREP",
};

export type FunnelRow = FunnelStep & { label: string; ofAll: number; lost: number };

/** Share of all registered accounts and the number lost since the previous step. */
export function funnelRows(steps: FunnelStep[]): FunnelRow[] {
  const total = steps[0]?.accounts ?? 0;
  return steps.map((step, i) => ({
    ...step,
    label: FUNNEL_LABEL[step.id],
    ofAll: total > 0 ? Math.round((step.accounts / total) * 100) : 0,
    lost: i === 0 ? 0 : (steps[i - 1]?.accounts ?? 0) - step.accounts,
  }));
}

/** The step where most accounts stop, or null when nobody stops. */
export function biggestLoss(rows: FunnelRow[]): FunnelRow | null {
  return rows.reduce<FunnelRow | null>((worst, row) => (row.lost > (worst?.lost ?? 0) ? row : worst), null);
}

export function formatMedian(hours: number | null): string {
  if (hours === null) return "—";
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} min`;
  return hours < 48 ? `${hours.toFixed(1)} h` : `${(hours / 24).toFixed(1)} days`;
}
