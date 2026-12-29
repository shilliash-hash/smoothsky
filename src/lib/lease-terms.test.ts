import { describe, expect, it } from 'vitest';
import { LEASE_TERMS, leaseBuyoutDue, leaseTermsUpTo, leaseWeeklyRate, snapLeaseTerm } from './lease-terms';

describe('lease term discounts (from weekly_rate)', () => {
  it('1 week = full rate', () => expect(leaseWeeklyRate(500, 1)).toBe(500));
  it('2 weeks = 5% off', () => expect(leaseWeeklyRate(500, 2)).toBe(475));
  it('3 weeks = 7% off', () => expect(leaseWeeklyRate(500, 3)).toBe(465));
  it('4 weeks = 9% off', () => expect(leaseWeeklyRate(500, 4)).toBe(455));
  it('10 weeks = 12% off, 26 weeks = 16% off', () => expect([leaseWeeklyRate(500, 10), leaseWeeklyRate(500, 26)]).toEqual([440, 420]));
  it('a legacy 5-week or 52-week contract gets the discount of the last reached term', () => expect([leaseWeeklyRate(500, 5), leaseWeeklyRate(500, 52)]).toEqual([455, 420]));
  it('longer is never more expensive per week', () => LEASE_TERMS.reduce((prev, t) => { expect(t.discount).toBeGreaterThanOrEqual(prev); return t.discount; }, 0));
  it('freelancers see 1-4 weeks', () => expect(leaseTermsUpTo(4).map(t => t.weeks)).toEqual([1, 2, 3, 4]));
  it('snaps any default to an offered term', () => expect([snapLeaseTerm(1), snapLeaseTerm(6), snapLeaseTerm(52), snapLeaseTerm(26, 4), snapLeaseTerm(0)]).toEqual([1, 4, 26, 4, 1]));
});

describe('lease buyout', () => {
  it('credits the full deposit and loyalty discount', () => expect(leaseBuyoutDue(100_000, 8, 3_000)).toEqual({ loyalty: 0.01, discounted: 99_000, due: 96_000 }));
  it('never goes below zero', () => expect(leaseBuyoutDue(2_000, 0, 3_000).due).toBe(0));
});
