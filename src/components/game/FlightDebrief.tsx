import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ClipboardList } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { formatCr } from "@/lib/rules";
import { landingMaintenanceNote } from "@/lib/maintenance";
import { flightDebriefComparison, type DebriefFlight } from "@/lib/flight-debrief";
import { flightDebriefQuery } from "@/lib/flight-details";
import { eventKindLabel, eventNoteLabel, flightReputationEventQuery } from "@/lib/reputation";
import { flightWeatherOpsQuery } from "@/lib/weather-ops";
import { WeatherOpsPanel } from "./WeatherOpsPanel";
import { ShareFlightCard } from "./ShareFlightCard";
import { RouteDebriefLine } from "./ScheduledRoutesCard";
import { ConnectionsDebrief } from "./ConnectingPassengers";

export function FlightDebrief({ flightNumber, route, flightId, label = "Debrief", className, ...baseFlight }: DebriefFlight & { flightNumber: string | null; route: string; flightId?: string; label?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const { data: details, isPending, error } = useQuery({
    ...flightDebriefQuery(flightId ?? ""),
    enabled: open && !!flightId,
  });
  const { data: repEvent } = useQuery({ ...flightReputationEventQuery(flightId ?? ""), enabled: open && !!flightId });
  const { data: weather } = useQuery({ ...flightWeatherOpsQuery(flightId ?? ""), enabled: open && !!flightId });
  const flight: DebriefFlight = details ? {
    settlement: details.settlement,
    estimate: details.estimate,
    telemetry: details.telemetry,
    estimatedMinutes: details.estimated_minutes,
    divertState: details.divert_state,
  } : baseFlight;
  const { settlement } = flight;
  const comparison = flightDebriefComparison(flight);
  const signed = (value: number) => `${value > 0 ? "+" : ""}${formatCr(value)}`;
  const data = settlement && typeof settlement === "object" && !Array.isArray(settlement) ? settlement : {};
  const number = (key: string) => typeof data[key] === "number" && Number.isFinite(data[key]) ? data[key] as number : null;
  const fpm = number("landing_rate_fpm");
  const tip = number("passenger_tip") ?? 0;
  const cargo = number("cargo_revenue") ?? 0;
  const tickets = number("ticket_revenue") ?? (number("revenue") === null ? null : Math.max(0, (number("revenue") ?? 0) - cargo));
  const rows: [string, number | null][] = [
    ["Ticket revenue", tickets],
    ...(cargo > 0 ? [["Cargo revenue", cargo] as [string, number]] : []),
    ...(tip > 0 ? [[`Passenger Butter Tip (+${number("passenger_tip_pct") ?? 0}%)`, tip] as [string, number]] : []),
    ["Fuel", comparison.finalFuelCost === null ? null : -comparison.finalFuelCost],
    ["Landing", comparison.finalLandingFee === null ? null : -comparison.finalLandingFee],
    ["Handling", number("handling_fee") === null ? null : -(number("handling_fee") ?? 0)],
    ["Maintenance reserve", number("maintenance") === null ? null : -(number("maintenance") ?? 0)],
    ...((number("lease_insurance") ?? 0) > 0 ? [["Lessor hull insurance (leased)", -(number("lease_insurance") ?? 0)] as [string, number]] : []),
  ];
  return <>
    <Button size="sm" variant="outline" className={className} onClick={() => setOpen(true)} aria-label={`Flight debrief ${flightNumber ?? route}`}><ClipboardList className="h-4 w-4" />{label}</Button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
        <DialogTitle>Flight Debrief</DialogTitle>
        <DialogDescription>{flightNumber ?? "Flight"} · {route}</DialogDescription>
        {open && flightId && isPending && <p className="text-sm text-muted-foreground">Loading the frozen plan and final telemetry…</p>}
        {open && flightId && error && <p role="alert" className="text-sm text-destructive">Debrief details are unavailable. Close and try again.</p>}
        {(!flightId || (!isPending && !error)) && <>
        {comparison.finalMinutes !== null && <div className="readout flex flex-wrap items-baseline gap-x-3 gap-y-1 border-t border-border pt-3 text-sm">
          <span>Actual time {(comparison.finalMinutes / 60).toFixed(2)} h</span>
          {comparison.estimatedMinutes !== null && <span className="text-muted-foreground">Est. {(comparison.estimatedMinutes / 60).toFixed(2)} h</span>}
          {comparison.minutesDelta !== null && <span className="text-xs text-muted-foreground">({comparison.minutesDelta > 0 ? "+" : ""}{Math.round(comparison.minutesDelta)} min)</span>}
        </div>}
        {fpm !== null && <div className="border-y border-border py-4">
          <p className="text-xs uppercase text-muted-foreground">Touchdown quality</p>
          <p className={`readout mt-2 ${tip > 0 ? "text-primary" : "text-muted-foreground"}`}>{typeof data["landing_rating"] === "string" ? data["landing_rating"] : "Landing"} ({fpm} fpm)</p>
          {tip === 0 && <p className="mt-1 text-xs text-muted-foreground">No passenger tip</p>}
          <p className="mt-2 text-xs text-muted-foreground">Airframe report (owned/leased): {landingMaintenanceNote(fpm, false)}</p>
          {Math.abs(fpm) > 600 && <p className="mt-1 text-xs text-amber">Spot Rental: {landingMaintenanceNote(fpm, true)}</p>}
        </div>}
        {weather && <WeatherOpsPanel data={weather} />}
        {repEvent && <div className="border-b border-border pb-3">
          <p className="text-xs uppercase text-muted-foreground">Airline reputation</p>
          <p className="readout mt-2 text-sm">
            <span className={repEvent.delta > 0 ? "text-success" : repEvent.delta < 0 ? "text-destructive" : "text-muted-foreground"}>{repEvent.delta > 0 ? "+" : ""}{Number(repEvent.delta).toFixed(2)}</span>
            <span className="text-muted-foreground"> → {Number(repEvent.score_after).toFixed(1)}</span>
            {repEvent.r !== null && <span className="text-muted-foreground"> · flight rated {repEvent.r}/100</span>}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">{eventKindLabel[repEvent.kind] ?? repEvent.kind}{repEvent.note && eventNoteLabel[repEvent.note] ? ` · ${eventNoteLabel[repEvent.note]}` : ""}</p>
          {repEvent.kind === "FLIGHT" && <p className="readout mt-1 text-xs text-muted-foreground">
            Landing {repEvent.c_landing ?? "—"} · Punctuality {repEvent.c_punctuality ?? "—"} · Completion {repEvent.c_completion ?? "—"} · Maintenance {repEvent.c_mx ?? "—"}
          </p>}
        </div>}
        <RouteDebriefLine estimate={flight.estimate} divertState={flight.divertState} open={open} />
        {flightId && <ConnectionsDebrief flightId={flightId} aircraftId={details?.aircraft_id} open={open} onLeave={() => setOpen(false)} />}
        <p className="text-xs uppercase text-amber">Financial Breakdown{flight.estimate ? " · Planned vs Final" : ""}</p>
        <dl className="readout space-y-3 text-sm">
          {rows.map(([label, value]) => <div key={label}>
            <div className="flex items-start justify-between gap-4"><dt className="min-w-0">{label === "Fuel" && comparison.isPersistentTank ? "Fuel (burned from tank)" : label}</dt><dd className={`shrink-0 ${value !== null && value > 0 ? "text-primary" : "text-muted-foreground"}`}>{value === null ? "—" : signed(value)}</dd></div>
            {label === "Fuel" && <dd className="mt-2 space-y-2 text-xs text-muted-foreground">
              {comparison.isPersistentTank
                ? <>
                  {comparison.fuelBoughtCost === null || comparison.fuelBoughtGal === null
                    ? <p>Paid before departure, when the fuel was bought. Not charged again at landing.</p>
                    : comparison.fuelBoughtGal > 0
                      ? <p className="flex justify-between gap-4 text-foreground"><span>Bought before departure: {comparison.fuelBoughtGal.toFixed(1)} gal</span><span className="shrink-0">{formatCr(-comparison.fuelBoughtCost)}</span></p>
                      : <p className="text-foreground">No fuel bought for this flight: the tanks already held enough.</p>}
                  {comparison.fuelBoughtCost !== null && comparison.fuelBoughtCost > 0 && <p>Already paid: a separate Fuel entry in Transaction history, dated at dispatch. Not charged again at landing.</p>}
                </>
                : <p className="text-amber">Pay-As-You-Burn · charged at landing</p>}
              <div className="flex flex-wrap gap-x-3 gap-y-1">
                {comparison.actualFuelGal !== null && <span>Actual {comparison.actualFuelGal.toFixed(1)} gal</span>}
                {comparison.actualFuelGal === null && comparison.billedFuelGal !== null && <span>Billed {comparison.billedFuelGal.toFixed(1)} gal</span>}
                {comparison.plannedFuelGal !== null && <span title="Operational fuel allowance: trip burn + reserve, excluding tankering">Est. {comparison.plannedFuelGal.toFixed(1)} gal (trip + reserve)</span>}
                {comparison.plannedFuelCost !== null && <span>Est. trip cost {formatCr(-comparison.plannedFuelCost)}</span>}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {(comparison.fuelStatus !== null || comparison.fuelSavings !== null) && <span className={`border px-2 py-1 ${comparison.fuelStatus === "overburn" ? "border-destructive/30 text-destructive" : comparison.fuelStatus === "saved" ? "border-primary/30 text-primary" : "border-amber/30 text-amber"}`}>
                  {comparison.fuelStatus === "overburn" ? "Overburn" : comparison.fuelStatus === "within_reserves" ? "Within planned reserves" : comparison.fuelStatus === "saved" ? "Saved" : "Cost delta"}
                  {comparison.fuelSavings !== null && <> · {comparison.isPersistentTank ? "Tank value delta" : "Cost delta"} {signed(comparison.fuelSavings)}</>}
                </span>}
                {comparison.floorApplied && <span className="border border-amber/30 px-2 py-1 text-amber" title={comparison.actualFuelGal !== null ? `Billed ${comparison.billedFuelGal?.toFixed(1)} gal instead of actual ${comparison.actualFuelGal.toFixed(1)} gal` : "Billing floor applied to the final leg"}>
                  {comparison.floorPct !== null ? `${Math.round(comparison.floorPct * 100)}% floor applied` : "Billing floor applied"}
                </span>}
              </div>
              {comparison.floorApplied && comparison.billedFuelGal !== null && <p>Billed {comparison.billedFuelGal.toFixed(1)} gal</p>}
            </dd>}
          </div>)}
          <div className="border-t border-border pt-4">
            <div className="flex flex-wrap justify-between gap-2 font-semibold"><dt className="text-amber">Cash credited at landing</dt><dd className={(comparison.cashCreditedAtLanding ?? 0) >= 0 ? "text-primary" : "text-destructive"}>{comparison.cashCreditedAtLanding === null ? "—" : signed(comparison.cashCreditedAtLanding)}</dd></div>
            <dd className="mt-1 text-xs text-muted-foreground">{(comparison.cashCreditedAtLanding ?? 0) < 0 ? "Net cash charged to company balance at touchdown" : "Net cash added to company balance at touchdown"}{comparison.isPersistentTank ? ". Fuel is not included: it was paid when bought." : ""}</dd>
          </div>
          <div className="border-t border-border pt-4">
            <div className="flex flex-wrap justify-between gap-2 font-semibold"><dt>Route contribution margin</dt><dd className={(comparison.finalNet ?? 0) >= 0 ? "text-primary" : "text-destructive"}>{comparison.finalNet === null ? "—" : formatCr(comparison.finalNet)}</dd></div>
            {comparison.isPersistentTank && <dd className="mt-1 text-xs text-muted-foreground">Counts the value of the fuel burned</dd>}
            {comparison.estimatedNet !== null && <dd className="mt-2 flex flex-wrap justify-between gap-2 text-xs">
              <span className="text-muted-foreground">vs Est. {formatCr(comparison.estimatedNet)}</span>
              {comparison.netDelta !== null && <span className={comparison.netDelta >= 0 ? "text-primary" : "text-destructive"}>Net delta: {signed(comparison.netDelta)}</span>}
            </dd>}
          </div>
        </dl>
        {flightId && details?.settlement && <ShareFlightCard flightId={flightId} />}
        </>}
      </DialogContent>
    </Dialog>
  </>;
}