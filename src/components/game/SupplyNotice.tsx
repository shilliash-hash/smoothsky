import { AlertTriangle, TrendingDown, TrendingUp, Minus } from "lucide-react";
import { InfoHint } from "@/components/game/InfoHint";
import { crisisKindLabel } from "@/lib/crisis";
import { demandPct, supplyTrend, zoneWhereLabel, type QuoteSupply } from "@/lib/supply";
import { cn } from "@/lib/utils";

const kindLabel = (kind: string) => crisisKindLabel[kind as keyof typeof crisisKindLabel] ?? kind;

/** CR-56 Dispatch badge: network demand frozen into this quote + 24 h trend from the rules already loaded. */
export function QuoteSupplyBadge({ supply, rules }: { supply: QuoteSupply; rules: Record<string, unknown> }) {
  if (supply.exempt) {
    return (
      <span className="inline-flex items-center gap-0.5">
        <span className="readout inline-flex items-center border border-primary/40 bg-primary/10 px-2 py-0.5 text-[10px] uppercase tracking-wide text-primary">
          {supply.exempt === "AIRLIFT" ? "Airlift · no demand penalties" : "Mission · fixed load"}
        </span>
        <InfoHint label="Network demand">
          <p>{supply.exempt === "AIRLIFT"
            ? "Flights to or from an active Airlift zone are never reduced by the demand wave or crisis zones."
            : "Missions carry a fixed load, so the demand wave and crisis zones do not apply."}</p>
        </InfoHint>
      </span>
    );
  }
  const trend = supplyTrend(rules);
  const TrendIcon = trend === "up" ? TrendingUp : trend === "down" ? TrendingDown : Minus;
  const low = Number(supply.pax_mult) < 0.9;
  return (
    <span className="inline-flex items-center gap-0.5">
      <span className={cn("readout inline-flex items-center gap-1 border px-2 py-0.5 text-[10px] uppercase tracking-wide",
        low ? "border-amber/50 bg-amber/10 text-amber" : "border-border bg-panel text-muted-foreground")}>
        Demand {demandPct(supply.pax_mult)}
        <TrendIcon className="h-3 w-3" aria-label={`Network demand ${trend === "flat" ? "steady" : trend === "up" ? "rising" : "falling"} over the next 24 h`} />
      </span>
      <InfoHint label="Network demand">
        <p>Passenger load × {Number(supply.pax_mult).toFixed(2)} · cargo × {Number(supply.cargo_mult).toFixed(2)}.</p>
        <p>The global demand wave moves slowly and predictably over a week and a month (now {demandPct(supply.wave)}
          {Number(supply.crisis_global) < 1 ? `, world crises −${Math.round((1 - Number(supply.crisis_global)) * 1000) / 10}%` : ""}).
          Plan big departures for the peaks. A good airline reputation recovers part of a low wave.</p>
        <p>Frozen at dispatch: later changes never touch this flight.</p>
      </InfoHint>
    </span>
  );
}

/** CR-56 D7: clear warning when the departure, destination or route is in a crisis zone (no dispatch block). */
export function SupplyZoneWarning({ supply }: { supply: QuoteSupply }) {
  if (supply.exempt || !supply.zones?.length) return null;
  const worst = Math.min(...supply.zones.map((z) => Number(z.factor)));
  const severe = worst < 0.5;
  return (
    <div role="alert" className={cn("mt-3 border px-3 py-2 text-sm",
      severe ? "border-destructive/60 bg-destructive/10 text-destructive" : "border-amber/60 bg-amber/10 text-amber")}>
      <p className="readout flex items-center gap-1.5 text-xs uppercase">
        <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
        Crisis zone on this flight
      </p>
      <ul className="mt-1 space-y-0.5 text-xs">
        {supply.zones.map((z) => (
          <li key={`${z.id}:${z.where}`}>
            {kindLabel(z.kind)} · {z.title}: {zoneWhereLabel[z.where]} ({z.distance_nm} NM){" "}
            <span className="readout">demand −{Math.round((1 - Number(z.factor)) * 100)}%</span>
          </li>
        ))}
      </ul>
      <p className="mt-1 text-[11px] text-muted-foreground">
        You can still dispatch. Passenger and cargo demand is reduced while the event lasts and recovers over a few days after it ends.
      </p>
    </div>
  );
}
