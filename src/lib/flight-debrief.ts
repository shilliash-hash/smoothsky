import type { Json } from "@/integrations/supabase/types";

function object(value: Json | null | undefined): { [key: string]: Json | undefined } {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function number(value: Json | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export type DebriefFlight = {
  settlement: Json | null;
  estimate?: Json | null;
  telemetry?: Json | null;
  estimatedMinutes?: number;
  divertState?: Json | null;
};

// Compare frozen dispatch values, never live prices or tank uplift payments.
export function flightDebriefComparison(flight: DebriefFlight) {
  const final = object(flight.settlement);
  const divert = object(flight.divertState);
  const plan = object(divert["contract"] ?? flight.estimate);
  const budget = object(plan["weight_budget"]);
  const telemetry = object(flight.telemetry);
  const pirep = object(telemetry["pirep"]);
  const legs = Array.isArray(final["legs"]) ? final["legs"].map(object) : [];
  const sumLegs = (key: string) => legs.reduce((sum, leg) => sum + (number(leg[key]) ?? 0), 0);
  const plannedTripFuelGal = number(budget["trip_fuel_gal"]) ?? number(plan["fuel_gal"]);
  const plannedReserveFuelGal = number(budget["reserve_fuel_gal"]);
  // Operational allowance excludes any tankering in target/planned full tanks.
  const plannedFuelGal = plannedTripFuelGal === null ? null : plannedTripFuelGal + (plannedReserveFuelGal ?? 0);
  const billedLast = number(final["billed_fuel_gal"]) ?? number(final["fuel_gal"]);
  const actualLast = number(final["actual_fuel_used_gal"]) ?? billedLast;
  const actualFuelGal = actualLast === null || legs.some(leg => number(leg["actual_fuel_used_gal"]) === null) ? null : actualLast + sumLegs("actual_fuel_used_gal");
  const billedFuelGal = billedLast === null ? null : billedLast + legs.reduce((sum, leg) => sum + (number(leg["billed_fuel_gal"]) ?? number(leg["fuel_used_gal"]) ?? 0), 0);
  const plannedFuelCost = number(plan["fuel_cost"]);
  const finalCost = number(final["fuel_cost"]);
  const finalFuelCost = finalCost === null ? null : finalCost + sumLegs("fuel_cost");
  const estimatedNet = number(plan["net"]);
  const finalNet = number(final["net"]);
  const isPersistentTank = Object.hasOwn(final, "fuel_uplift_gal") || Object.hasOwn(object(flight.estimate), "fuel_uplift_gal");
  // Bought before departure (posted at dispatch, ramp adjustments included). A divert keeps the first purchase in the
  // contract and the last one in the estimate; purchases between them are not stored, so no total is shown then.
  const purchases = legs.length === 0 ? [object(flight.estimate)] : legs.length === 1 && divert["contract"] ? [plan, object(flight.estimate)] : [];
  const sumPurchases = (key: string) => {
    const values = purchases.map(p => number(p[key]));
    return !isPersistentTank || values.length === 0 || values.some(v => v === null) ? null : values.reduce<number>((sum, v) => sum + (v ?? 0), 0);
  };
  const fuelBoughtGal = sumPurchases("fuel_uplift_gal");
  const fuelBoughtCost = sumPurchases("fuel_uplift_cost");
  // Previous divert costs were already settled at the alternate airport.
  const priorLegCosts = sumLegs("fuel_cost") + sumLegs("landing_fee");
  const cashCreditedAtLanding = finalNet === null || (isPersistentTank && finalCost === null)
    ? null
    : finalNet + priorLegCosts + (isPersistentTank ? finalCost ?? 0 : 0);
  const reportedHours = number(pirep["flight_time_hours"]) ?? number(telemetry["flight_time_hours"]);
  const finalMinutes = reportedHours !== null ? reportedHours * 60 + sumLegs("minutes") : number(final["minutes"]) ?? flight.estimatedMinutes ?? null;
  const estimatedMinutes = number(plan["minutes"]) ?? flight.estimatedMinutes ?? null;
  const floorPct = number(final["fuel_billing_floor_pct"]);
  const floorApplied = actualLast !== null && billedLast !== null && billedLast - actualLast > 0.0001;
  const landingFee = number(final["landing_fee"]);
  const fuelStatus = actualFuelGal === null || plannedFuelGal === null || plannedTripFuelGal === null
    ? null
    : actualFuelGal > plannedFuelGal ? "overburn" : actualFuelGal <= plannedTripFuelGal ? "saved" : "within_reserves";
  return {
    plannedFuelGal, plannedTripFuelGal, plannedReserveFuelGal, fuelStatus,
    actualFuelGal, billedFuelGal, plannedFuelCost, finalFuelCost,
    fuelSavings: plannedFuelCost !== null && finalFuelCost !== null ? plannedFuelCost - finalFuelCost : null,
    fuelBoughtGal, fuelBoughtCost,
    estimatedNet, finalNet, isPersistentTank, cashCreditedAtLanding,
    netDelta: estimatedNet !== null && finalNet !== null ? finalNet - estimatedNet : null,
    finalMinutes, estimatedMinutes,
    minutesDelta: finalMinutes !== null && estimatedMinutes !== null ? finalMinutes - estimatedMinutes : null,
    floorApplied, floorPct,
    finalLandingFee: landingFee === null ? null : landingFee + sumLegs("landing_fee"),
  };
}