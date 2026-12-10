export type FlightMode = "commercial" | "cargo" | "ferry";

export function flightModePayload(mode: FlightMode, cargoKg: number, capacity: number) {
  const maximum = Math.max(0, Math.floor(capacity));
  if (mode === "ferry") return { allCargo: true, cargoKg: 0 };
  const minimum = mode === "cargo" ? Math.min(10, maximum) : 0;
  return { allCargo: mode === "cargo", cargoKg: Math.min(maximum, Math.max(minimum, cargoKg)) };
}

export function flightModeRange(mode: FlightMode, rangeNm: number, usableRangePct: number) {
  return Math.floor(rangeNm * (mode === "ferry" ? 1 : usableRangePct));
}

export function commercialRangeError(error: string) {
  return /(?:usable|commercial) payload range|commercial range/i.test(error);
}

export function canDispatchPayload(mode: FlightMode, passengers: number, cargoKg: number) {
  return mode === "ferry" ? passengers === 0 && cargoKg === 0 : passengers > 0 || cargoKg > 0;
}
/** CR-43: passenger aircraft fly Commercial (+ belly cargo) or Ferry; dedicated freighters fly Freighter (All-Cargo) or Ferry. */
export function availableFlightModes(isFreighter: boolean): FlightMode[] {
  return isFreighter ? ["cargo", "ferry"] : ["commercial", "ferry"];
}

export function normalizeFlightMode(mode: FlightMode, isFreighter: boolean): FlightMode {
  return availableFlightModes(isFreighter).includes(mode) ? mode : isFreighter ? "cargo" : "commercial";
}
