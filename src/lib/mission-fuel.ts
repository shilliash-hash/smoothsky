import type { Quote } from "./operations";
import type { RouteWaypoint } from "./route-waypoints";

/**
 * CR-110: fuel choice for flights whose route and load are already fixed (Special Missions, Relay Freight, Airport
 * Special Ops, warehouse shipments). Display maths only, from the quote already on screen: moving the slider sends no
 * request. The server applies the same rules again at dispatch (set_target_fuel, flight_weight_budget, reserve_dispatch_fuel).
 */
export type FuelQuote = Pick<Quote, "tank" | "fuel_market" | "weight_budget">;
type Tank = NonNullable<Quote["tank"]>;

export type SimbriefFlight = { flightNumber: string | null; route: RouteWaypoint[] | null };
export type FuelChoice = { targetGal: number | null; simbrief: SimbriefFlight | null };
export const NO_FUEL_CHOICE: FuelChoice = { targetGal: null, simbrief: null };

const money = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;

/** The slider works in whole gallons. When not even one whole gallon fits between the limits, the quoted fuel stays. */
export function clampTarget(tank: Tank, gal: number, maxGal = tank.max_target_gal): number {
  const min = Math.ceil(tank.min_target_gal);
  const max = Math.floor(maxGal);
  return max < min ? tank.target_fuel_gal : Math.min(max, Math.max(min, Math.round(gal)));
}

/** The tank as the server will plan it for this target: uplift and its price follow flight_tank_plan (docs/sql/0127). */
export function tankWithTarget(tank: Tank, targetGal: number | null, maxGal = tank.max_target_gal): Tank {
  const max = Math.max(tank.target_fuel_gal, maxGal);
  if (targetGal === null) return { ...tank, max_target_gal: max };
  const target = clampTarget(tank, targetGal, max);
  const added = tank.persistent ? Math.max(0, target - tank.current_fuel_gal) : target;
  return { ...tank, max_target_gal: max, target_fuel_gal: target, added_fuel_gal: added, uplift_cost: tank.persistent ? money(added * tank.fuel_price_effective_per_gal) : 0 };
}

/** Warehouse only: market cargo is optional, so fuel may take its place. Goods and passengers stay on board. */
export function maxFuelWithoutMarketCargo(q: FuelQuote, marketKg: number): number | undefined {
  const wb = q.weight_budget;
  if (!q.tank || !wb?.fuel_kg_per_gal || !wb.fuel_capacity_gal || wb.payload_kg === undefined) return undefined;
  const room = (wb.mtow_kg - wb.empty_weight_kg - (wb.payload_kg - Math.max(0, marketKg))) / wb.fuel_kg_per_gal;
  return Math.max(q.tank.max_target_gal, Math.min(wb.fuel_capacity_gal, room));
}

/** Tells the player why a load does not fit when the reason is the fuel already in the tanks. */
export function fuelErrorHint(message: string): string {
  return /exceeds MTOW/i.test(message) ? `${message}. Fuel already in the tanks counts towards this limit and cannot be unloaded.` : message;
}
