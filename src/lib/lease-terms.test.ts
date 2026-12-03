import { describe, expect, it, vi } from 'vitest';

// Keep these arithmetic tests independent of auth and server transport.
vi.mock('@/integrations/supabase/auth-middleware', () => ({ requireSupabaseAuth: {} }));
vi.mock('@tanstack/react-start', () => ({
  createServerFn: () => {
    const chain = {
      middleware: () => chain,
      inputValidator: () => chain,
      handler: () => () => {},
    };
    return chain;
  },
}));

import { progressiveLeaseRate } from './fleet.functions';

describe('CR-24 progressive lease previews', () => {
  it('charges 5% total for one week', () => expect(progressiveLeaseRate(350_000, 1, 950)).toBe(17_500));
  it('charges 6% total across two weeks', () => expect(progressiveLeaseRate(350_000, 2, 950)).toBe(10_500));
  it('charges 7% total across three weeks', () => expect(progressiveLeaseRate(350_000, 3, 950)).toBe(8_166.67));
  it('charges 9% total across four weeks', () => expect(progressiveLeaseRate(350_000, 4, 950)).toBe(7_875));
  it('rounds total commitment before the weekly amount, as SQL does', () => expect(progressiveLeaseRate(100.09, 2, 950)).toBe(3.01));
  it('preserves the catalogue fallback when purchase price is missing', () => expect(progressiveLeaseRate(0, 4, 950)).toBe(950));
});