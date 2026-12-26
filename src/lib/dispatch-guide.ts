import type { FlightMode } from "./flight-mode";
import type { Quote } from "./operations";
import { bestPayloadMix, payloadPlanning } from "./payload-planning";

/** CR-108: guided dispatch. Display only: no requests, no writes, nothing here changes a quote. */
export const DISPATCH_GUIDE_KEY = "smoothsky_dispatch_guide";
export const DISPATCH_GUIDE_STEPS = ["aircraft", "board", "adhoc", "signals", "simbrief", "mode", "fuel", "prices", "cargo", "review", "dispatch"] as const;
export type DispatchGuideStep = (typeof DISPATCH_GUIDE_STEPS)[number];

/** On until the player switches it off; the choice is stored in this browser only. */
export const parseDispatchGuide = (raw: string | null) => raw !== "off";

const FIRST_PLANNING_STEP = DISPATCH_GUIDE_STEPS.indexOf("simbrief");

/** Falls back to the step whose choice is still missing, e.g. after the player changes the aircraft halfway through. */
export function reachableGuideStep(index: number, hasAircraft: boolean, hasDestination: boolean): number {
  if (!hasAircraft) return 0;
  if (!hasDestination && index >= FIRST_PLANNING_STEP) return DISPATCH_GUIDE_STEPS.indexOf("board");
  return Math.min(DISPATCH_GUIDE_STEPS.length - 1, Math.max(0, index));
}

/** Reason why Next is locked, or null when the player may go on. */
export function guideStepBlock(index: number, hasAircraft: boolean, hasDestination: boolean): string | null {
  if (!hasAircraft) return "Select an aircraft to continue";
  if (index === FIRST_PLANNING_STEP - 1 && !hasDestination) return "Pick a route or enter an ICAO to continue";
  return null;
}

export type CargoAdvice = { cargoKg: number; bestCargoKg: number; bestPassengers: number; gain: number };

/** What "Auto-load best mix" would add to the current load, from the quote already on screen. */
export function cargoAdvice(quote: Quote | null, mode: FlightMode, passengers: number | null, cargoKg: number, targetFuel: number | null): CargoAdvice | null {
  if (!quote || mode === "ferry") return null;
  const current = payloadPlanning(quote, mode, passengers, cargoKg, targetFuel);
  if (!current) return null;
  const mix = bestPayloadMix(quote, mode, targetFuel);
  const best = payloadPlanning(quote, mode, mix.passengers, mix.cargoKg, targetFuel);
  if (!best) return null;
  return { cargoKg: current.cargoKg, bestCargoKg: best.cargoKg, bestPassengers: best.passengers, gain: Math.max(0, best.quote.net - current.quote.net) };
}

export type Box = { top: number; left: number; width: number; height: number };
type Size = { width: number; height: number };

/** Card position beside the highlighted box: right, left, below, above; otherwise the bottom corner that covers the box least. */
export function placeGuideCard(target: Box | null, card: Size, view: Size, gap = 14, margin = 12): { top: number; left: number } {
  const maxTop = Math.max(margin, view.height - card.height - margin);
  const maxLeft = Math.max(margin, view.width - card.width - margin);
  if (!target) return { top: maxTop, left: maxLeft };
  const clamp = (v: number, max: number) => Math.min(max, Math.max(margin, v));
  const right = target.left + target.width + gap;
  const left = target.left - gap - card.width;
  const below = target.top + target.height + gap;
  const above = target.top - gap - card.height;
  if (right <= maxLeft) return { top: clamp(target.top, maxTop), left: right };
  if (left >= margin) return { top: clamp(target.top, maxTop), left };
  if (below <= maxTop) return { top: below, left: clamp(target.left, maxLeft) };
  if (above >= margin) return { top: above, left: clamp(target.left, maxLeft) };
  return { top: maxTop, left: target.left + target.width / 2 < view.width / 2 ? maxLeft : margin };
}
