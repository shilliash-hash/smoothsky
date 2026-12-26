import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronUp, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { ActiveRelayLeg, RelayDetails, RelayRow, useRefreshCoop } from "./RelayBoard";
import {
  opsOpenShipments,
  specialOpsBoardQuery,
  timeLeft,
  type SpecialOpsBoardRow,
} from "@/lib/airport-development";
import { myCoopQuery } from "@/lib/coop";
import type { PreviewAircraft } from "@/lib/mission-preview";
import { missionCargoCapacity } from "@/lib/missions";
import { formatCr } from "@/lib/rules";

/**
 * CR-107: Airport Special Ops tab on /missions. One cached read (docs/sql/0205) shared with the tab counter, no polling.
 * Shipments are CR-32 relay contracts and use the relay rows as they are: one reservation, one settlement path.
 */
export function SpecialOpsBoard({
  fleet,
  bonus,
  hasAirline,
  focusId,
  now,
}: {
  fleet: PreviewAircraft[];
  bonus: number;
  hasAirline: boolean;
  /** Op opened from the radar card: expanded and scrolled into view. */
  focusId?: string | undefined;
  now: number;
}) {
  const board = useQuery({ ...specialOpsBoardQuery, enabled: hasAirline });
  const mine = useQuery({ ...myCoopQuery, enabled: hasAirline });
  const refresh = useRefreshCoop();
  const [details, setDetails] = useState<string | null>(null);
  if (!hasAirline)
    return (
      <p className="mt-3 border-y border-border py-8 text-muted-foreground">
        Airport Special Ops need an airline.
      </p>
    );
  const ops = board.data ?? [];
  const active = mine.data?.active ?? null;
  const activeTier =
    ops.flatMap((o) => o.contracts).find((c) => c.id === active?.contract_id)?.lift_tier ?? null;
  return (
    <div className="mt-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-3xl text-sm text-muted-foreground">
          Long shipments published by airports that players have developed to level 2 or higher.
          Open to every airline, no delivery deadline, ACARS only. Fly a shipment in one go or with
          stops under the Relay Freight rules: 65% of the pay on landing, 35% when the cargo
          arrives. The cargo counts towards the development of the airport where it lands.
        </p>
        <Button size="sm" variant="outline" disabled={board.isFetching} onClick={() => refresh()}>
          <RefreshCw className="h-4 w-4" />
          Refresh
        </Button>
      </div>
      {active && <ActiveRelayLeg leg={active} liftTier={activeTier} fleet={fleet} bonus={bonus} />}
      <div className="mt-4 divide-y divide-border border-y border-border">
        {board.isLoading && (
          <p className="py-8 text-muted-foreground">Loading Airport Special Ops…</p>
        )}
        {board.error && (
          <p role="alert" className="py-8 text-destructive">
            {board.error.message}
          </p>
        )}
        {focusId && board.data && !ops.some((o) => o.id === focusId) && (
          <p className="py-3 text-sm text-amber">
            The Special Op you opened from the map has ended.
          </p>
        )}
        {ops.map((op) => (
          <OpRow
            key={op.id}
            op={op}
            fleet={fleet}
            bonus={bonus}
            canReserve={!active}
            focused={op.id === focusId}
            now={now}
            onDetails={setDetails}
          />
        ))}
        {board.data !== undefined && ops.length === 0 && (
          <p className="py-8 text-muted-foreground">
            No Airport Special Ops right now. They appear at airports of level 2 or higher, at most
            a few a day.
          </p>
        )}
      </div>
      <Dialog open={!!details} onOpenChange={(o) => !o && setDetails(null)}>
        <DialogContent className="max-w-2xl">
          {details && <RelayDetails id={details} />}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function OpRow({
  op,
  fleet,
  bonus,
  canReserve,
  focused,
  now,
  onDetails,
}: {
  op: SpecialOpsBoardRow;
  fleet: PreviewAircraft[];
  bonus: number;
  canReserve: boolean;
  focused: boolean;
  now: number;
  onDetails: (id: string) => void;
}) {
  const [shown, setShown] = useState(focused);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focused) ref.current?.scrollIntoView({ block: "center" });
  }, [focused]);
  const open = opsOpenShipments(op);
  const moving = op.contracts.filter(
    (c) => c.state === "RESERVED" || c.state === "IN_FLIGHT",
  ).length;
  // Same rule as reserve_coop_leg: an available aircraft at the cargo's position that lifts the load.
  const ready = fleet.find(
    (f) =>
      !f.returned_at &&
      f.status === "AVAILABLE" &&
      open.some(
        (c) =>
          c.current_icao === f.location_icao && missionCargoCapacity(f.type, bonus) >= c.cargo_kg,
      ),
  );
  return (
    <div ref={ref} className={focused ? "-mx-3 bg-amber/5 px-3 py-4 ring-1 ring-amber/50" : "py-4"}>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 items-start gap-3">
          <span aria-hidden="true" className="text-lg leading-6 text-amber">
            ◉
          </span>
          <div className="min-w-0">
            <p className="readout flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-primary">
              <End icao={op.origin_icao} name={op.origin_name} />
              <span aria-hidden="true">→</span>
              <span className="sr-only">to</span>
              <End icao={op.dest_icao} name={op.dest_name} />
              <span className="border border-amber/60 px-1 text-[11px] text-amber">
                {op.origin_icao} L{op.origin_level}
              </span>
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {op.cargo_kg.toLocaleString()} kg per shipment ·{" "}
              {Math.round(op.distance_nm).toLocaleString()} NM · suits T{op.tier}
              {op.reference_type ? `, e.g. ${op.reference_type}` : ""}
              {op.min_runway_ft ? ` (runway ≥ ${op.min_runway_ft.toLocaleString()} ft)` : ""}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {open.length} open · {moving} on the way · {op.delivered}/{op.shipments} delivered
              {Date.parse(op.expires_at) > now
                ? ` · offer ends in ${timeLeft(op.expires_at, now)}`
                : " · shipments under way"}
              {ready && (
                <span className="text-primary">
                  {" "}
                  · {ready.registration} is ready at {ready.location_icao}
                </span>
              )}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <span className="readout text-sm text-amber">
            {formatCr(Number(op.reward_each))} per shipment
          </span>
          <Button
            size="sm"
            variant={open.length > 0 && !shown ? "default" : "outline"}
            aria-expanded={shown}
            aria-controls={`op-${op.id}`}
            onClick={() => setShown((v) => !v)}
          >
            {shown ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
            {shown ? "Hide shipments" : `Shipments (${op.contracts.length})`}
          </Button>
        </div>
      </div>
      {shown && (
        <div
          id={`op-${op.id}`}
          className="mt-3 divide-y divide-border border-l-2 border-amber/40 pl-4"
        >
          {op.contracts.map((c) => (
            <RelayRow
              key={c.id}
              row={c}
              canReserve={canReserve}
              fleet={fleet}
              bonus={bonus}
              onDetails={() => onDetails(c.id)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function End({ icao, name }: { icao: string; name: string | null }) {
  return (
    <span
      className="inline-flex min-w-0 items-baseline gap-1.5"
      title={name ? `${icao} · ${name}` : icao}
    >
      <span>{icao}</span>
      {name && (
        <span className="max-w-[16rem] truncate font-sans text-[0.85em] font-normal text-muted-foreground">
          {name}
        </span>
      )}
    </span>
  );
}
