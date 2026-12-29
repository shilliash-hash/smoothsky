// CR-24 / CR-131: lease term discounts are applied to the aircraft type's weekly_rate (never purchase_price).
// Same grid as lease_term_discount / lease_term_allowed in docs/sql/0220; SQL is the authority.
export const LEASE_TERMS = [
  { weeks: 1, discount: 0 },
  { weeks: 2, discount: 0.05 },
  { weeks: 3, discount: 0.07 },
  { weeks: 4, discount: 0.09 },
  { weeks: 10, discount: 0.12 },
  { weeks: 26, discount: 0.16 },
] as const;

/** Terms offered to this player (freelancers have a shorter limit). */
export function leaseTermsUpTo(maxWeeks: number) {
  return LEASE_TERMS.filter(t => t.weeks <= maxWeeks);
}

/** Longest offered term that is not longer than the wanted one (the admin default can be any number of weeks). */
export function snapLeaseTerm(weeks: number, maxWeeks = Infinity) {
  return leaseTermsUpTo(maxWeeks).reduce<number>((best, t) => (t.weeks <= weeks ? t.weeks : best), 1);
}

export function leaseTermDiscount(weeks: number) {
  return LEASE_TERMS.reduce<number>((best, t) => (weeks >= t.weeks ? t.discount : best), 0);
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
