import { useState } from "react";
import { X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { flightNumberSchema } from "@/lib/flight-number";
import { simbriefRampToGallons, LITRES_PER_GAL } from "@/lib/fuel-units";
import { clampTarget, tankWithTarget, type FuelChoice, type FuelQuote } from "@/lib/mission-fuel";
import type { SimbriefPlan } from "@/lib/pilot.functions";
import { formatVolume, useUnitPreferences } from "@/lib/unit-preferences";
import { FuelTankPanel } from "./FuelTankPanel";
import { SimbriefImport } from "./SimbriefImport";

/**
 * CR-110: the /dispatch fuel panel and SimBrief import for flights with a fixed route and load. No requests of its own
 * except the SimBrief import on click. Renders nothing while the server sends no tank data (before docs/sql/0207).
 */
export function MissionFuelPanel({ quote, origin, destination, choice, onChange, maxGal, showNumber = true }: {
  quote: FuelQuote; origin: string; destination: string; choice: FuelChoice; onChange: (c: FuelChoice) => void; maxGal?: number | undefined;
  /** false where the window has its own flight number field. */
  showNumber?: boolean;
}) {
  const [units] = useUnitPreferences();
  const [importKey, setImportKey] = useState(0);
  const perGal = quote.weight_budget?.fuel_kg_per_gal;
  if (!quote.tank) return null;
  const tank = tankWithTarget(quote.tank, choice.targetGal, maxGal);
  const onImport = (plan: SimbriefPlan) => {
    const number = plan.flightNumber?.slice(0, 8) ?? null;
    const gal = plan.rampFuel && perGal ? simbriefRampToGallons(plan.rampFuel.value, plan.rampFuel.unit, perGal / LITRES_PER_GAL) : null;
    const target = gal === null ? choice.targetGal : clampTarget(tank, gal, tank.max_target_gal);
    if (gal !== null && target !== null) {
      const set = formatVolume(target, units.volume);
      if (Math.abs(target - gal) > 1) toast.warning(`SimBrief ramp fuel ${formatVolume(gal, units.volume)} is outside the limits of this flight. Set to ${set}.`);
      else toast.info(`Target fuel synced from SimBrief ramp fuel: ${set}`);
    }
    onChange({ targetGal: target, simbrief: { flightNumber: number && flightNumberSchema.safeParse(number).success ? number : null, route: plan.route } });
  };
  const sb = choice.simbrief;
  return (
    <div className="w-full">
      <FuelTankPanel tank={tank} value={tank.target_fuel_gal} onChange={(v) => onChange({ ...choice, targetGal: v })} market={quote.fuel_market}
        {...(perGal ? { kgPerLitre: perGal / LITRES_PER_GAL } : {})} {...(quote.weight_budget ? { reserveGal: quote.weight_budget.reserve_fuel_gal } : {})} />
      <div className="mt-4">
        <SimbriefImport key={importKey} origin={origin} destination={destination} onImport={onImport} />
        {sb && <p className="readout -mt-2 mb-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>SimBrief plan{showNumber ? ` · flight number ${sb.flightNumber ?? "assigned automatically"}` : ""}{sb.route ? ` · route with ${Math.max(0, sb.route.length - 2)} ${sb.route.length === 3 ? "fix" : "fixes"}` : ""}</span>
          <Button size="sm" variant="ghost" onClick={() => { onChange({ ...choice, simbrief: null }); setImportKey(k => k + 1); }}><X className="h-3 w-3" />Remove</Button>
        </p>}
      </div>
    </div>
  );
}
