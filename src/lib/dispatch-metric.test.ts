import { describe, expect, it } from 'vitest';
import { dispatchMetricValue, estimatedBlockMinutes, parseDispatchMetric, routeAirMinutes } from './dispatch-metric';
describe('Dispatch block hour economics', () => {
  it('adds the agreed 18 minutes exactly once', () => { expect(estimatedBlockMinutes(120)).toBe(138); });
  it('uses net contribution over block hours, not revenue or airborne hours', () => { expect(dispatchMetricValue(1742.28, 120, 'bh')).toBeCloseTo(757.5130434783, 6); });
  it('preserves total net without requiring time', () => { expect(dispatchMetricValue(1742.28, null, 'total')).toBe(1742.28); });
  it('preserves losses in BH mode', () => { expect(dispatchMetricValue(-230, 120, 'bh')).toBe(-100); });
  it('restores browser BH choice and defaults to total', () => { expect(parseDispatchMetric('bh')).toBe('bh'); expect(parseDispatchMetric('invalid')).toBe('total'); expect(parseDispatchMetric(null)).toBe('total'); });
  it('uses existing catalogue cruise speed for discovery', () => { expect(routeAirMinutes(700,350)).toBe(120); });
  it('rejects unknown or invalid time rather than inventing profitable rates', () => {
    expect(dispatchMetricValue(100, 0, 'bh')).toBeNull(); expect(dispatchMetricValue(100, null, 'bh')).toBeNull();
    expect(dispatchMetricValue(null, 60, 'bh')).toBeNull(); expect(routeAirMinutes(700,0)).toBeNull();
  });
});
