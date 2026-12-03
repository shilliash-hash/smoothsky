// CR-24: lease term discounts are applied to the aircraft type's weekly_rate (never purchase_price).
export const LEASE_TERMS = [
  { weeks: 1, discount: 0 },
  { weeks: 2, discount: 0.05 },
  { weeks: 3, discount: 0.07 },
  { weeks: 4, discount: 0.09 },
] as const;

export function leaseTermDiscount(weeks: number) {
  if (weeks >= 4) return 0.09;
  if (weeks >= 3) return 0.07;
  if (weeks >= 2) return 0.05;
  return 0;
}

export function leaseWeeklyRate(weeklyRate: number, weeks: number) {
  return Math.round(weeklyRate * (1 - leaseTermDiscount(weeks)) * 100) / 100;
}

/** Buyout: depreciated value minus loyalty discount (0.5% per 4 paid weeks, max 10%) minus 100% of the deposit. */
export function leaseBuyoutDue(depreciatedValue: number, paidWeeks: number, deposit: number) {
  const loyalty = Math.min(0.10, Math.floor(Math.max(paidWeeks, 0) / 4) * 0.005);
  const discounted = Math.round(depreciatedValue * (1 - loyalty) * 100) / 100;
  return { loyalty, discounted, due: Math.max(0, Math.round((discounted - deposit) * 100) / 100) };
}
