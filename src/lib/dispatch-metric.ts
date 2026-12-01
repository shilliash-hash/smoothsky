import { useSyncExternalStore } from 'react';
import { formatCr } from './rules';

export type DispatchMetric = 'total' | 'bh';
export const DISPATCH_METRIC_KEY = 'smoothsky_dispatch_metric';
// Display-only allowance, never changes fuel, settlement or maintenance hours.
export const BLOCK_ALLOWANCE_MINUTES = 18;
const EVENT = 'smoothsky-dispatch-metric';
let fallback: DispatchMetric = 'total';
export const parseDispatchMetric = (raw: string | null): DispatchMetric => raw === 'bh' ? 'bh' : 'total';
function read(): DispatchMetric {
  try { return parseDispatchMetric(localStorage.getItem(DISPATCH_METRIC_KEY)); } catch { return fallback; }
}
function subscribe(cb: () => void) {
  window.addEventListener(EVENT, cb); window.addEventListener('storage', cb);
  return () => { window.removeEventListener(EVENT, cb); window.removeEventListener('storage', cb); };
}
export function useDispatchMetricPreference() {
  const metric = useSyncExternalStore(subscribe, read, () => 'total' as const);
  return [metric, (next: DispatchMetric) => {
    fallback = next;
    try { localStorage.setItem(DISPATCH_METRIC_KEY, next); } catch { /* session fallback */ }
    window.dispatchEvent(new Event(EVENT));
  }] as const;
}
export function estimatedBlockMinutes(airMinutes: number | null): number | null {
  return airMinutes !== null && Number.isFinite(airMinutes) && airMinutes > 0 ? airMinutes + BLOCK_ALLOWANCE_MINUTES : null;
}
export function routeAirMinutes(distance: number, cruise: number): number | null {
  return Number.isFinite(distance) && distance > 0 && Number.isFinite(cruise) && cruise > 0 ? distance / cruise * 60 : null;
}
export function dispatchMetricValue(net: number | null, airMinutes: number | null, metric: DispatchMetric): number | null {
  if (net === null || !Number.isFinite(net)) return null;
  if (metric === 'total') return net;
  const block = estimatedBlockMinutes(airMinutes);
  return block === null ? null : net * 60 / block;
}
export function dispatchMetricLabel(net: number | null, airMinutes: number | null, metric: DispatchMetric): string {
  const value = dispatchMetricValue(net, airMinutes, metric);
  return value === null ? 'Est. unavailable' : `Est. ${value > 0 ? '+' : ''}${formatCr(value)}${metric === 'bh' ? '/BH' : ''}`;
}
