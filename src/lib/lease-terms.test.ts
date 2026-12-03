import { describe, expect, it } from 'vitest';
import { leaseBuyoutDue, leaseWeeklyRate } from './lease-terms';

describe('lease term discounts (from weekly_rate)', () => {
  it('1 week = full rate', () => expect(leaseWeeklyRate(500, 1)).toBe(500));
  it('2 weeks = 5% off', () => expect(leaseWeeklyRate(500, 2)).toBe(475));
  it('3 weeks = 7% off', () => expect(leaseWeeklyRate(500, 3)).toBe(465));
  it('4 weeks = 9% off', () => expect(leaseWeeklyRate(500, 4)).toBe(455));
  it('never scales with purchase price', () => expect(leaseWeeklyRate(500, 52)).toBe(455));
});

describe('lease buyout', () => {
  it('credits the full deposit and loyalty discount', () => expect(leaseBuyoutDue(100_000, 8, 3_000)).toEqual({ loyalty: 0.01, discounted: 99_000, due: 96_000 }));
  it('never goes below zero', () => expect(leaseBuyoutDue(2_000, 0, 3_000).due).toBe(0));
});
