import { useMemo, useState } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Link } from "@tanstack/react-router";
import { Boxes, ChevronUp, Info, Lock, Map, Plane, RefreshCw, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatCr } from "@/lib/rules";
import { fuelErrorHint, NO_FUEL_CHOICE, tankWithTarget, type FuelChoice } from "@/lib/mission-fuel";
import { MissionFuelPanel } from "./MissionFuelPanel";
import { RelayPreview } from "./RelayPreview";
import { CrisisBadge } from "./CrisisBadge";
import { Switch } from "@/components/ui/switch";
import { missionCargoCapacity } from "@/lib/missions";
import type { PreviewAircraft } from "@/lib/mission-preview";
import {
  cargoLabel,
  coopContractQuery,
  liftLabel,
  myCoopQuery,
  relayBoardQuery,
  relayTierChips,
  COOP_KEYS,
  type CoopActiveLeg,
  type CoopBoardRow,
  type CoopSectorPreview,
} from "@/lib/coop";
import {
  dispatchCoopSector,
  previewCoopSector,
  releaseCoopLeg,
  releaseCoopRofr,
  reserveCoopLeg,
} from "@/lib/coop.functions";

const nm = (v: number) => `${Math.round(Number(v)).toLocaleString()} NM`;
const left = (to: string) => {
  const ms = new Date(to).getTime() - Date.now();
  if (ms <= 0) return "expired";
  const h = Math.floor(ms / 3600000);
  return h >= 24
    ? `${Math.floor(h / 24)} d ${h % 24} h`
    : `${h} h ${Math.floor((ms % 3600000) / 60000)} min`;
};

export function useRefreshCoop() {
  const qc = useQueryClient();
  return () =>
    Promise.all(COOP_KEYS.map((queryKey) => qc.invalidateQueries({ queryKey: [...queryKey] })));
}

/** CR-32 Relay Freight tab. Mounted only while the tab is open, so nothing is fetched before that. */
export function RelayBoard({
  fleet,
  bonus,
  hasAirline,
}: {
  fleet: PreviewAircraft[];
  bonus: number;
  hasAirline: boolean;
}) {
  // CR-94: both filters run on the server (keyset pages stay complete); counters arrive with the first page.
  const [tier, setTier] = useState<number | null>(null);
  const [fits, setFits] = useState(false);
  const board = useInfiniteQuery(relayBoardQuery({ tier, fits }));
  const mine = useQuery(myCoopQuery);
  const refresh = useRefreshCoop();
  const rows = useMemo(() => board.data?.pages.flatMap((p) => p.rows) ?? [], [board.data]);
  const first = board.data?.pages[0];
  const active = mine.data?.active ?? null;
  const [details, setDetails] = useState<string | null>(null);
  return (
    <div className="mt-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-3xl text-sm text-muted-foreground">
          Long-haul durable cargo moved by several airlines. Every leg is paid only for bringing the
          cargo closer to its final destination (great-circle distance, each mile paid once): 65% on
          landing, 35% held until the cargo arrives. Intermediate hubs refund that flight's landing
          and handling fees. Technical stops inside a leg are allowed. ACARS only.
        </p>
        <div className="flex items-center gap-3">
          {Number(mine.data?.escrow_held ?? 0) > 0 && (
            <span className="readout text-xs text-amber">
              Escrow pending {formatCr(Number(mine.data?.escrow_held))}
            </span>
          )}
          <Button size="sm" variant="outline" disabled={board.isFetching} onClick={() => refresh()}>
            <RefreshCw className="h-4 w-4" />
            Refresh
          </Button>
        </div>
      </div>
      {active && (
        <ActiveRelayLeg
          leg={active}
          liftTier={first?.my_lift_tier ?? null}
          fleet={fleet}
          bonus={bonus}
        />
      )}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <div
          className="flex flex-wrap items-center gap-2"
          role="group"
          aria-label="Filter by the lowest tier that lifts the load"
        >
          <span className="text-xs uppercase text-muted-foreground">Lifts from</span>
          <Button
            size="sm"
            variant={tier === null ? "default" : "outline"}
            className="h-7 rounded-full px-3 text-xs"
            aria-pressed={tier === null}
            onClick={() => setTier(null)}
          >
            All ({first?.open ?? 0})
          </Button>
          {relayTierChips(first?.counts, tier).map((c) => (
            <Button
              key={c.tier}
              size="sm"
              variant={tier === c.tier ? "default" : "outline"}
              className="h-7 rounded-full px-3 text-xs"
              aria-pressed={tier === c.tier}
              onClick={() => setTier(c.tier)}
            >
              T{c.tier} ({c.n})
            </Button>
          ))}
        </div>
        {hasAirline && (
          <label className="flex items-center gap-2 text-sm text-muted-foreground">
            <Switch checked={fits} onCheckedChange={setFits} />
            Fits my fleet
          </label>
        )}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        The lowest aircraft tier that can lift the load. Not every type of that tier can, and any
        aircraft with enough capacity may fly it.
      </p>
      <div className="mt-4 divide-y divide-border border-y border-border">
        {board.isLoading && <p className="py-8 text-muted-foreground">Loading relay contracts…</p>}
        {board.error && (
          <p role="alert" className="py-8 text-destructive">
            {board.error.message}
          </p>
        )}
        {rows.map((r) => (
          <RelayRow
            key={r.id}
            row={r}
            canReserve={hasAirline && !active}
            fleet={fleet}
            bonus={bonus}
            onDetails={() => setDetails(r.id)}
          />
        ))}
        {!board.isLoading && rows.length === 0 && (
          <p className="py-8 text-muted-foreground">
            {tier !== null || fits
              ? "No relay contracts match this filter."
              : "No relay contracts on the board right now."}
          </p>
        )}
      </div>
      {board.hasNextPage && (
        <Button
          className="mt-3"
          size="sm"
          variant="outline"
          disabled={board.isFetchingNextPage}
          onClick={() => board.fetchNextPage()}
        >
          Load more
        </Button>
      )}
      <Dialog open={!!details} onOpenChange={(o) => !o && setDetails(null)}>
        <DialogContent className="max-w-2xl">
          {details && <RelayDetails id={details} />}
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** CR-94: lowest tier able to lift the load. Square like the other relay tags: it informs, unlike the round mission pills. */
function LiftTag({ tier }: { tier: number | null | undefined }) {
  const label = liftLabel(tier);
  if (!label) return null;
  return (
    <span
      className="readout inline-flex shrink-0 items-center whitespace-nowrap border border-primary/60 px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-primary"
      title={`Tier ${tier} is the lowest tier with an aircraft that can lift this load. Any aircraft with enough capacity may fly it.`}
    >
      {label}
    </span>
  );
}

export function RelayRow({
  row: r,
  canReserve,
  fleet,
  bonus,
  onDetails,
}: {
  row: CoopBoardRow;
  canReserve: boolean;
  fleet: PreviewAircraft[];
  bonus: number;
  onDetails: () => void;
}) {
  const reserve = useServerFn(reserveCoopLeg);
  const rofr = useServerFn(releaseCoopRofr);
  const refresh = useRefreshCoop();
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(false);
  const open = r.state === "AVAILABLE" || (r.state === "ROFR" && r.rofr_mine);
  const ready = fleet.find(
    (f) =>
      !f.returned_at &&
      f.status === "AVAILABLE" &&
      f.location_icao === r.current_icao &&
      missionCargoCapacity(f.type, bonus) >= r.cargo_kg,
  );
  const lastLeg = r.legs_left <= 1;
  const done = Math.max(0, Number(r.total_distance_nm) - Number(r.remaining_nm));
  return (
    <div className="flex flex-wrap items-center justify-between gap-4 py-4">
      <div className="flex items-start gap-3">
        <Boxes className="h-5 w-5 text-amber" />
        <div>
          <p className="readout flex flex-wrap items-center gap-2 text-primary">
            <span>
              {r.origin_icao} → {r.final_dest_icao} · now at {r.current_icao}
            </span>
            <LiftTag tier={r.lift_tier} />
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {cargoLabel[r.cargo_category] ?? r.cargo_category} · {r.cargo_kg.toLocaleString()} kg
            {r.cargo_condition !== "INTACT" ? ` · ${r.cargo_condition.toLowerCase()}` : ""} ·{" "}
            {nm(done)} of {nm(r.total_distance_nm)} done · {r.legs_count} leg
            {r.legs_count === 1 ? "" : "s"} flown · next leg ≥ {nm(r.min_leg_nm)}
            {lastLeg ? ` (last leg: straight to ${r.final_dest_icao})` : ""}
            {r.my_progress_nm > 0 ? ` · your share ${nm(r.my_progress_nm)}` : ""} · expires in{" "}
            {left(r.expires_at)}
          </p>
          {r.crisis_tag && <CrisisBadge tag={r.crisis_tag} />}
          {r.special_ops_level != null && (
            <span
              className="readout mt-1 inline-flex items-center gap-1 border border-amber/60 bg-amber/10 px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-amber"
              title={`Airport Special Ops from a level ${r.special_ops_level} airport. Cargo counts towards the development of the airport where it lands.`}
            >
              ◉ Special Ops · {r.origin_icao} L{r.special_ops_level}
            </span>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-3">
        <span
          className="readout text-sm text-amber"
          title="Paid per NM of progress toward the destination"
        >
          {formatCr(Number(r.rate_per_nm))}/NM ·{" "}
          {formatCr(Number(r.rate_per_nm) * Number(r.remaining_nm))} left
        </span>
        {r.state === "IN_FLIGHT" && (
          <span className="readout text-xs text-muted-foreground">
            In flight{r.mine ? " (yours)" : ""}
          </span>
        )}
        {r.state === "RESERVED" && (
          <span className="readout text-xs text-muted-foreground">
            Reserved{r.mine ? " (yours)" : ""}
          </span>
        )}
        {r.state === "ROFR" && !r.rofr_mine && (
          <span className="readout flex items-center gap-1 text-xs text-muted-foreground">
            <Lock className="h-3 w-3" />
            First refusal · {r.rofr_until ? left(r.rofr_until) : ""}
          </span>
        )}
        {r.rofr_mine && (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await rofr({ data: { contract: r.id } });
                await refresh();
                toast.success("Relay opened to all airlines");
              } catch (e) {
                toast.error(e instanceof Error ? e.message : "Unable to release");
              } finally {
                setBusy(false);
              }
            }}
          >
            Release to all airlines
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          aria-expanded={preview}
          aria-controls={`relay-preview-${r.id}`}
          onClick={() => setPreview((v) => !v)}
        >
          {preview ? <ChevronUp className="h-4 w-4" /> : <Map className="h-4 w-4" />}
          Preview
        </Button>
        <Button size="sm" variant="outline" onClick={onDetails}>
          <Info className="h-4 w-4" />
          Details
        </Button>
        {open && (
          <form
            className="flex items-center gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              try {
                const leg = await reserve({
                  data: { contract: r.id, to: to || r.final_dest_icao },
                });
                await refresh();
                toast.success(
                  `Leg reserved to ${leg.planned_to_icao} · ${nm(leg.planned_progress_nm)} progress`,
                );
              } catch (err) {
                toast.error(err instanceof Error ? err.message : "Unable to reserve");
                void refresh(); // taken or expired: drop it from the list
              } finally {
                setBusy(false);
              }
            }}
          >
            <Input
              aria-label="Leg destination ICAO"
              className="h-9 w-28 uppercase"
              placeholder={lastLeg ? r.final_dest_icao : "Hub ICAO"}
              value={to}
              maxLength={8}
              disabled={lastLeg}
              onChange={(e) => setTo(e.target.value.toUpperCase())}
            />
            <Button
              size="sm"
              type="submit"
              disabled={busy || !canReserve || !ready}
              title={
                !canReserve
                  ? "Finish or release your current relay leg first"
                  : !ready
                    ? `Park an available aircraft carrying ≥ ${r.cargo_kg} kg at ${r.current_icao}`
                    : undefined
              }
            >
              Reserve leg
            </Button>
          </form>
        )}
      </div>
      {preview && <RelayPreview row={r} fleet={fleet} bonus={bonus} />}
    </div>
  );
}

export function ActiveRelayLeg({
  leg,
  liftTier,
  fleet,
  bonus,
}: {
  leg: CoopActiveLeg;
  liftTier: number | null;
  fleet: PreviewAircraft[];
  bonus: number;
}) {
  const preview = useServerFn(previewCoopSector);
  const dispatch = useServerFn(dispatchCoopSector);
  const release = useServerFn(releaseCoopLeg);
  const refresh = useRefreshCoop();
  const qc = useQueryClient();
  const candidates = fleet.filter(
    (f) =>
      !f.returned_at &&
      f.status === "AVAILABLE" &&
      f.location_icao === leg.current_icao &&
      missionCargoCapacity(f.type, bonus) >= leg.cargo_kg,
  );
  const lastSector = leg.sectors_count + 1 >= leg.max_sectors;
  const [aircraft, setAircraft] = useState("");
  const [to, setTo] = useState(leg.planned_to_icao);
  const [quote, setQuote] = useState<CoopSectorPreview | null>(null);
  const [fuel, setFuel] = useState<FuelChoice>(NO_FUEL_CHOICE);
  const tank = quote?.tank ? tankWithTarget(quote.tank, fuel.targetGal) : null;
  const [busy, setBusy] = useState(false);
  const waiting = leg.status === "RESERVED";
  return (
    <section className="instrument mt-6 p-5">
      <p className="readout flex flex-wrap items-center gap-2 text-xs uppercase text-amber">
        Your relay leg #{leg.leg_no}
        <LiftTag tier={liftTier} />
      </p>
      <h2 className="mt-1 text-xl font-semibold">
        {leg.current_icao} → {leg.planned_to_icao}{" "}
        <span className="text-sm font-normal text-muted-foreground">
          (final {leg.final_dest_icao})
        </span>
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        {leg.cargo_kg.toLocaleString()} kg · {cargoLabel[leg.cargo_category] ?? leg.cargo_category}{" "}
        · sector {Math.min(leg.sectors_count + 1, leg.max_sectors)} of max {leg.max_sectors}
        {waiting
          ? ` · dispatch within ${left(leg.reserved_until)}`
          : " · sector in the air — fly it with ACARS"}
      </p>
      {waiting ? (
        <div className="mt-4 grid gap-3 md:grid-cols-[1fr_8rem_auto_auto] md:items-end">
          <label className="text-xs uppercase text-muted-foreground">
            Aircraft at {leg.current_icao}
            <select
              className="mt-2 block w-full rounded-sm border border-input bg-panel p-3 text-sm normal-case text-foreground"
              value={aircraft}
              onChange={(e) => {
                setAircraft(e.target.value);
                setQuote(null);
                setFuel(NO_FUEL_CHOICE);
              }}
            >
              <option value="">
                {candidates.length
                  ? "Select aircraft"
                  : `No suitable aircraft at ${leg.current_icao}`}
              </option>
              {candidates.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.registration} · {f.type?.model} ·{" "}
                  {missionCargoCapacity(f.type, bonus).toLocaleString()} kg
                </option>
              ))}
            </select>
          </label>
          <label className="text-xs uppercase text-muted-foreground">
            Land at
            <Input
              className="mt-2 uppercase"
              value={to}
              maxLength={8}
              disabled={lastSector}
              onChange={(e) => {
                setTo(e.target.value.toUpperCase());
                setQuote(null);
                setFuel(NO_FUEL_CHOICE);
              }}
            />
          </label>
          <Button
            variant="outline"
            disabled={busy || !aircraft || !to}
            onClick={async () => {
              setBusy(true);
              try {
                setQuote(await preview({ data: { leg: leg.leg_id, aircraft, to } }));
              } catch (e) {
                setQuote(null);
                toast.error(e instanceof Error ? fuelErrorHint(e.message) : "Quote failed");
              } finally {
                setBusy(false);
              }
            }}
          >
            Quote
          </Button>
          <Button
            disabled={busy || !quote}
            onClick={async () => {
              setBusy(true);
              try {
                await dispatch({
                  data: {
                    leg: leg.leg_id,
                    aircraft,
                    to,
                    ...(fuel.targetGal !== null && tank ? { targetFuelGal: tank.target_fuel_gal } : {}),
                    ...(fuel.simbrief?.flightNumber ? { flightNumber: fuel.simbrief.flightNumber } : {}),
                    ...(fuel.simbrief?.route ? { routeWaypoints: fuel.simbrief.route } : {}),
                  },
                });
                await Promise.all([
                  refresh(),
                  qc.invalidateQueries({ queryKey: ["fleet-overview"] }),
                ]);
                toast.success("Relay sector dispatched — fly it with ACARS");
              } catch (e) {
                toast.error(e instanceof Error ? fuelErrorHint(e.message) : "Dispatch failed");
              } finally {
                setBusy(false);
              }
            }}
          >
            <Plane className="h-4 w-4" />
            Dispatch sector
          </Button>
          {quote && (
            <p className="readout text-xs text-muted-foreground md:col-span-4">
              {to === leg.planned_to_icao || quote.coop.final ? "Leg end" : "Technical stop"} ·{" "}
              {nm(quote.distance_nm)} flown · progress {nm(quote.coop.progress_nm)} · payout{" "}
              {formatCr(quote.coop.estimated_payout)} ({formatCr(quote.coop.estimated_immediate)} on
              landing) · trip fuel burn {formatCr(-quote.fuel_cost)} · fees{" "}
              {formatCr(-(quote.landing_fee + quote.handling_fee))}
              {!quote.coop.final && to === leg.planned_to_icao ? " (refunded at the hub)" : ""} ·
              maintenance {formatCr(-quote.maintenance)}
              {tank?.persistent ? ` · fuel paid at dispatch ${formatCr(-tank.uplift_cost)}` : ""}
            </p>
          )}
          {quote && (
            <div className="md:col-span-4">
              <MissionFuelPanel
                quote={quote}
                origin={leg.current_icao}
                destination={to}
                choice={fuel}
                onChange={setFuel}
              />
            </div>
          )}
          {lastSector && (
            <p className="text-xs text-amber md:col-span-4">
              Last allowed sector of this leg: it must land at {leg.planned_to_icao}.
            </p>
          )}
        </div>
      ) : (
        <Button asChild variant="outline" className="mt-4">
          <Link to="/dispatch">Open Dispatch</Link>
        </Button>
      )}
      {waiting && (
        <Button
          variant="ghost"
          size="sm"
          className="mt-3 text-muted-foreground hover:text-destructive"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await release({ data: { leg: leg.leg_id } });
              await refresh();
              toast.success("Leg released — the cargo stays at " + leg.current_icao);
            } catch (e) {
              toast.error(e instanceof Error ? e.message : "Unable to release");
            } finally {
              setBusy(false);
            }
          }}
        >
          <Undo2 className="h-4 w-4" />
          Release leg
        </Button>
      )}
    </section>
  );
}

export function RelayDetails({ id }: { id: string }) {
  const { data, isLoading, error } = useQuery(coopContractQuery(id));
  if (isLoading) return <p className="text-muted-foreground">Loading…</p>;
  if (error || !data)
    return (
      <p role="alert" className="text-destructive">
        {error?.message ?? "Contract not found"}
      </p>
    );
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {data.origin_icao} → {data.final_dest_icao} · {data.cargo_kg.toLocaleString()} kg
        </DialogTitle>
        <DialogDescription>
          {cargoLabel[data.cargo_category] ?? data.cargo_category} · {data.status.toLowerCase()} ·
          cargo {data.cargo_condition.toLowerCase()} · {nm(data.paid_progress_nm)} of{" "}
          {nm(data.total_distance_nm)} paid · contract value {formatCr(data.total_reward)}
        </DialogDescription>
      </DialogHeader>
      <div className="max-h-[60vh] space-y-3 overflow-y-auto text-sm">
        {data.legs.length === 0 && <p className="text-muted-foreground">No legs flown yet.</p>}
        {data.legs.map((l) => (
          <div key={l.leg_no} className="border-b border-border pb-2">
            <p className="readout">
              Leg {l.leg_no} · {l.company ?? "—"} · {l.from_icao} → {l.planned_to_icao} ·{" "}
              {l.status.toLowerCase()}
            </p>
            <p className="text-xs text-muted-foreground">
              progress {nm(l.progress_nm)} · paid {formatCr(l.payout)}
              {l.hub_fee_refund > 0 ? ` · hub refund ${formatCr(l.hub_fee_refund)}` : ""}
              {l.escrow > 0
                ? ` · escrow ${formatCr(l.escrow)} (${(l.escrow_status ?? "").toLowerCase()})`
                : ""}
            </p>
            {l.sectors.map((s) => (
              <p key={s.sector_no} className="text-xs text-muted-foreground">
                └ {s.from_icao} → {s.to_icao} · {s.status.toLowerCase()} · {nm(s.progress_nm)}
                {s.touchdown_rating
                  ? ` · ${s.touchdown_rating.toLowerCase()}${s.touchdown_fpm != null ? ` ${Math.round(s.touchdown_fpm)} fpm` : ""}`
                  : ""}
              </p>
            ))}
          </div>
        ))}
      </div>
    </>
  );
}
