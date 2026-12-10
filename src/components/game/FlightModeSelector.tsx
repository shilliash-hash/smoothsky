import { Package, PlaneTakeoff, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { availableFlightModes, flightModeRange, type FlightMode } from "@/lib/flight-mode";

const modes = [
  { value: "commercial", label: "Commercial", detail: "PAX + belly cargo", icon: Users },
  { value: "cargo", label: "Freighter", detail: "Main deck + lower hold", icon: Package },
  { value: "ferry", label: "Ferry", detail: "Empty repositioning", icon: PlaneTakeoff },
] as const;

/** CR-43: PAX aircraft show Commercial/Ferry, dedicated freighters show Freighter/Ferry (All-Cargo conversion retired). */
export function FlightModeSelector({ value, onChange, rangeNm, usableRangePct, isFreighter = false }: {
  value: FlightMode; onChange: (mode: FlightMode) => void;
  rangeNm: number; usableRangePct: number; isFreighter?: boolean;
}) {
  const allowed = availableFlightModes(isFreighter);
  const available = modes.filter(item => allowed.includes(item.value));
  return <fieldset>
    <legend className="mb-3 text-xs uppercase text-muted-foreground">Flight mode</legend>
    <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Flight mode">
      {available.map(({ value: mode, label, detail, icon: Icon }, index) => <Button
        key={mode} role="radio" aria-checked={value === mode} aria-label={label}
        tabIndex={value === mode ? 0 : -1}
        title={detail}
        variant={value === mode ? "default" : "outline"}
        className="h-auto min-h-28 min-w-0 flex-col gap-1.5 rounded-sm px-1.5 py-3 text-center whitespace-normal"
        onClick={() => onChange(mode)}
        onKeyDown={(event) => {
          const direction = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
          if (!direction && event.key !== "Home" && event.key !== "End") return;
          event.preventDefault();
          const nextIndex = event.key === "Home" ? 0 : event.key === "End" ? available.length - 1 : (index + direction + available.length) % available.length;
          const next = available[nextIndex];
          if (!next) return;
          onChange(next.value);
          (event.currentTarget.parentElement?.children.item(nextIndex) as HTMLElement | null)?.focus();
        }}
      >
        <Icon aria-hidden="true" />
        <span className="text-xs font-semibold">{label}</span>
        <span className="text-[10px] leading-4">{detail}</span>
        <span className="readout text-[10px] leading-4">{flightModeRange(mode, rangeNm, usableRangePct)} NM · {mode === "ferry" ? "Empty ferry" : "MTOW budget"}</span>
      </Button>)}
    </div>
  </fieldset>;
}
