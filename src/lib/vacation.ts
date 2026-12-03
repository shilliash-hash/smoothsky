// CR-30 Company Vacation Mode — pure helpers mirrored by supabase/migrations/0104 SQL.
export const VACATION_POOL_DAYS = 60;
const DAY_MS = 86_400_000;

export type VacationStatus = { pool_days: number; year: number; days_used: number; days_remaining: number; active: boolean; starts_at: string | null; ends_at: string | null };

/** Do not even start operational reads for a paused company. */
export async function loadDispatchWhenOpen(status: VacationStatus | null, load: () => Promise<unknown>): Promise<void> {
  if (status?.active) return;
  await load();
}

export function vacationDaysRemaining(daysUsed: number, usedYear: number, nowYear: number, pool = VACATION_POOL_DAYS): number {
  return usedYear !== nowYear ? pool : Math.max(0, pool - daysUsed);
}
/** Days deducted on return: ceil(real duration), min 1, capped by what is left. */
export function vacationDaysCharged(startsAt: Date, endedAt: Date, remaining: number): number {
  const days = Math.max(1, Math.ceil((endedAt.getTime() - startsAt.getTime()) / DAY_MS));
  return Math.min(days, Math.max(0, remaining));
}
export function vacationRequestError(days: number, remaining: number, activeFlights: number): string | null {
  if (!Number.isInteger(days) || days < 1 || days > remaining) return `Choose between 1 and ${remaining} days.`;
  if (activeFlights > 0) return "Complete or cancel active flights before starting a vacation.";
  return null;
}
/** Contract due dates move forward by exactly the real vacation duration. */
export function shiftDueDate(due: Date, startsAt: Date, endedAt: Date): Date {
  return new Date(due.getTime() + Math.max(0, endedAt.getTime() - startsAt.getTime()));
}
