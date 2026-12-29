import { createFileRoute, Link, redirect, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useServerFn } from "@tanstack/react-start";
import { fleetOverviewQuery, registrationRulesQuery } from "@/lib/fleet";
import { leaseAction, purchaseAircraft, rentAircraft, type SpotDeliveryOption } from "@/lib/fleet.functions";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AcquisitionConfirmation } from "@/components/game/AcquisitionConfirmation";
import { getCareer } from "@/lib/pilot.functions";
import { queryOptions } from "@tanstack/react-query";
import { aircraftTypesQuery, companyQuery, fleetQuery, ledgerQuery } from "@/lib/game";
import { economyQuery } from "@/lib/game";
import { canAffordLease, formatCr, leaseUpfrontCost } from "@/lib/rules";
import { Button } from "@/components/ui/button";
import { AppShell } from "@/components/game/AppShell";
import { basesQuery } from "@/lib/bases";
import { canInvest } from "@/lib/bases-rules";
import { acquisitionBlock, acquisitionDue, canAcquireWithLicense, DEFAULT_SPOT_RENTAL_MULTIPLIER, spotRentalPrice, spotRentalBreakdown, rentalWarmupRemaining, type AcquisitionMode } from '@/lib/market-rules';
import { registrationRule } from '@/lib/registration-rules';
import { FREELANCER_DEFAULTS, freelancerQuery, isFreelancer } from '@/lib/freelancer';
import { leaseTermDiscount, leaseWeeklyRate, snapLeaseTerm } from '@/lib/lease-terms';
import { LeaseTermPicker } from '@/components/game/LeaseTermPicker';
import { AircraftLineUp, AircraftProfile, hasAircraftArt, pickLineUp } from '@/components/game/AircraftProfile';

const rentalCareerQuery = queryOptions({ queryKey: ["career"], queryFn: () => getCareer() });

/** CR-43: local catalogue filter, remembered in this browser only (no extra query). */
type KindFilter = "all" | "passenger" | "freighter";
const KIND_FILTER_KEY = "ss.market.kind";
const KIND_FILTERS: { value: KindFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "passenger", label: "Passenger" },
  { value: "freighter", label: "Freighters" },
];

export const Route = createFileRoute("/_authenticated/market")({
  beforeLoad: async ({ context }) => {
    const c = await context.queryClient.fetchQuery(companyQuery);
    if (!c) throw redirect({ to: "/onboarding" });
  },
  loader: async ({ context }) => { await Promise.all([context.queryClient.ensureQueryData(fleetOverviewQuery), context.queryClient.ensureQueryData(registrationRulesQuery), context.queryClient.ensureQueryData(basesQuery), context.queryClient.ensureQueryData(rentalCareerQuery), context.queryClient.ensureQueryData(economyQuery)]); },
  head: () => ({ meta: [{ title: "Aircraft market — SmoothSky" }, { name: "description", content: "Buy, lease or rent aircraft for one flight in SmoothSky." }, { property: "og:title", content: "Aircraft market — SmoothSky" }, { property: "og:description", content: "Buy, lease or rent aircraft for one flight in SmoothSky." }, { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary_large_image" }] }),
  component: Market,
});

function Market() {
  const qc = useQueryClient();
  const { data: overview } = useSuspenseQuery(fleetOverviewQuery);
  const { data: bases } = useSuspenseQuery(basesQuery);
  const invest = bases.health ? canInvest(bases.health.status) : false;
  const action = useServerFn(leaseAction);
  const buy = useServerFn(purchaseAircraft);
  const rent = useServerFn(rentAircraft);
  const navigate = useNavigate();
  const { data: career } = useSuspenseQuery(rentalCareerQuery);
  const { data: registrationRules } = useSuspenseQuery(registrationRulesQuery);
  const [mode, setMode] = useState<AcquisitionMode>("lease");
  const [tierFilter, setTierFilter] = useState<number | null>(null);
  const [kindFilter, setKindFilter] = useState<KindFilter>("all");
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(KIND_FILTER_KEY);
      if (saved === "passenger" || saved === "freighter") setKindFilter(saved);
    } catch { /* storage unavailable */ }
  }, []);
  function chooseKind(value: KindFilter) {
    setKindFilter(value);
    setTierFilter(null);
    try { window.localStorage.setItem(KIND_FILTER_KEY, value); } catch { /* storage unavailable */ }
  }
  const [purchasing, setPurchasing] = useState<string | null>(null);
  const [registration, setRegistration] = useState("");
  const [delivery, setDelivery] = useState<SpotDeliveryOption | null>(null);
  const [clock, setClock] = useState<number | null>(null);
  useEffect(() => { setClock(Date.now()); const timer = setInterval(() => setClock(Date.now()), 60_000); return () => clearInterval(timer); }, []);
  const [weeks, setWeeks] = useState(() => snapLeaseTerm(overview.rules.default_lease_weeks));
  const { data: economy } = useSuspenseQuery(economyQuery);
  const rentalMultiplier = Number(economy['spot_rental_multiplier'] ?? DEFAULT_SPOT_RENTAL_MULTIPLIER);
  const depositRatio = Number(economy['spot_rental_deposit_ratio'] ?? 0);
  const warmupHours = Number(economy['secondary_hub_rental_warmup_hours'] ?? 0);
  const warmups = clock === null ? [] : bases.bases.filter(b => b.base_type !== 'MAIN').map(b => ({ icao: b.airport_icao, remaining: rentalWarmupRemaining(b.created_at, warmupHours, clock) })).filter(b => b.remaining > 0);
  const { data: company } = useSuspenseQuery(companyQuery);
  const c = company;
  const { data: types = [] } = useQuery(aircraftTypesQuery);
  const { data: ledger = [] } = useQuery(ledgerQuery(c?.id ?? ""));
  const { data: fleet = [] } = useQuery(fleetQuery(c?.id ?? ""));
  const [busy, setBusy] = useState<string | null>(null);
  const balance = bases.health?.balance ?? ledger[0]?.balance_after ?? 0;
  // CR-97: display limits only; docs/sql/0192 triggers enforce them.
  const freelancer = isFreelancer(c);
  const { data: freelance } = useQuery({ ...freelancerQuery, enabled: freelancer });
  const limits = freelance ?? FREELANCER_DEFAULTS;
  const maxWeeks = freelancer ? limits.max_lease_weeks : 26;
  useEffect(() => { setWeeks(w => snapLeaseTerm(w, maxWeeks)); }, [maxWeeks]);
  const full = freelancer ? fleet.length >= 1 : fleet.filter(f=>f.ownership === "LEASED").length >= Number(economy?.['max_active_leases'] ?? 3);
  const fleetFull = full && (mode === 'lease' || freelancer);
  const fullText = freelancer ? 'One work aircraft at a time' : 'Fleet limit reached';

  const catalogue = useMemo(() => types.filter(t=>t.active && (!freelancer || t.tier <= limits.max_tier)), [types, freelancer, limits.max_tier]);
  // CR-105: to-scale line-up above the cards; a click brings the card into view and rings it for a moment.
  const lineUp = useMemo(() => pickLineUp(kindFilter === "all" ? catalogue : catalogue.filter(t => (kindFilter === "freighter") === !!t.is_freighter), tierFilter)
    .map(t => ({ id: t.id, manufacturer: t.manufacturer, model: t.model, tier: t.tier, locked: !canAcquireWithLicense(mode, t.tier, career.type_ratings) })), [catalogue, kindFilter, tierFilter, mode, career.type_ratings]);
  const [ringed, setRinged] = useState<string | null>(null);
  const ringTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(ringTimer.current), []);
  const showCard = useCallback((id: string) => {
    document.getElementById(`market-${id}`)?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "center" });
    setRinged(id);
    window.clearTimeout(ringTimer.current);
    ringTimer.current = window.setTimeout(() => setRinged(null), 2600);
  }, []);

  if (!c) return null;
  const kindCounts = { all: catalogue.length, passenger: catalogue.filter(t => !t.is_freighter).length, freighter: catalogue.filter(t => t.is_freighter).length };
  const activeTypes = kindFilter === "all" ? catalogue : catalogue.filter(t => (kindFilter === "freighter") === !!t.is_freighter);
  const tierCounts = new Map<number, number>();
  for (const t of activeTypes) tierCounts.set(t.tier, (tierCounts.get(t.tier) ?? 0) + 1);
  const tiers = [...tierCounts.keys()].sort((a, b) => a - b);
  const visibleTypes = tierFilter === null ? activeTypes : activeTypes.filter(t => t.tier === tierFilter);
  const rule = registrationRule(registrationRules, c.home_base?.country);
  const block = acquisitionBlock({ health: bases.health, ...(mode === 'lease' ? { weeks } : {}), busy: busy !== null }) ?? (mode === 'lease' && weeks > maxWeeks ? `Freelancers can lease for 1–${maxWeeks} weeks` : null);
  const purchaseType = types.find(t=>t.id===purchasing);
  const confirmationBlock = purchaseType ? (!canAcquireWithLicense(mode, purchaseType.tier, career.type_ratings) ? `Requires Tier ${purchaseType.tier} license` : block ?? (fleetFull ? fullText : mode === 'buy' && purchaseType.purchase_price <= 0 ? 'Not for sale' : balance < acquisitionDue(mode, mode === 'lease' ? { ...purchaseType, weekly_rate: leaseWeeklyRate(purchaseType.weekly_rate, weeks) } : purchaseType, rentalMultiplier, depositRatio) ? 'Insufficient funds' : null)) : null;
  async function confirmAcquisition() {
    if (!purchaseType || busy || confirmationBlock) return;
    setBusy(purchaseType.id);
    try {
      if (mode === 'lease') await action({ data: { action: 'sign', type: purchaseType.id, weeks } });
      else if (mode === 'rent') {
        const rented: unknown = await rent({ data: { type: purchaseType.id, registration, ...(delivery ? { airport: delivery.icao } : {}) } });
        const rentalId = typeof rented === 'string' ? rented : rented && typeof rented === 'object' && 'id' in rented && typeof (rented as { id: unknown }).id === 'string' ? (rented as { id: string }).id : null;
        setPurchasing(null);
        await qc.invalidateQueries();
        toast.success(`Single-flight rental delivered to ${delivery?.icao ?? 'your home base'}`);
        void navigate({ to: '/dispatch', search: rentalId ? { aircraft: rentalId } : {} } as never);
        return;
      }
      else await buy({ data: { type: purchaseType.id, registration } });
      setPurchasing(null);
      await qc.invalidateQueries();
      toast.success(mode === 'lease' ? 'Lease signed — aircraft at your home base' : 'Aircraft purchased — delivered to your home base');
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Acquisition failed'); }
    finally { setBusy(null); }
  }

  return (
    <AppShell company={c}>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="readout text-xs uppercase text-amber">Fleet acquisition</p>
          <h1 className="mt-1 text-3xl font-semibold">Aircraft market</h1>
          <p className="mt-2 max-w-xl text-sm text-muted-foreground">{mode === "lease" ? "Security deposit and first weekly payment due upfront." : mode === "rent" ? `One flight · ${Number((rentalMultiplier * 100).toFixed(2))}% of weekly rate · non-refundable fee · refundable deposit · no weekly commitments.` : "Purchase outright · delivered to your home base · no weekly lease payments."}</p>
        </div>
        <div className="instrument px-4 py-3 text-right">
          <p className="text-xs uppercase text-muted-foreground">Available funds</p>
          <p className="readout text-xl text-primary">{formatCr(balance)}</p>
        </div>
      </div>
      <div className="mt-6 flex flex-wrap items-center gap-2"><Tabs value={mode} onValueChange={value => { if (value === "lease" || value === "rent" || value === "buy") setMode(value); }}><TabsList><TabsTrigger value="lease">Lease</TabsTrigger><TabsTrigger value="rent">Spot Rent (1 Flight)</TabsTrigger>{!freelancer && <TabsTrigger value="buy">Buy aircraft</TabsTrigger>}</TabsList></Tabs>
      <Button asChild variant="outline" size="sm"><Link to="/used-market">Used market</Link></Button></div>
      {freelancer && <p className="mt-4 max-w-3xl text-sm text-muted-foreground">Freelancers use one work aircraft at a time, Tier 1–{limits.max_tier}, rented or leased for up to {limits.max_lease_weeks} weeks. To own an aircraft, buy a private one from your pilot wallet in your <Link to="/profile" className="text-primary underline">profile</Link>.</p>}
      {!invest && <p role="alert" className="mt-4 text-destructive">Outstanding obligations · Aircraft acquisitions suspended</p>}
      {invest && block && <p role="alert" className="mt-4 text-amber">{block}{!rule && ` (${c.home_base?.country ?? 'unknown'})`}</p>}
      {mode === "lease" && <div className="mt-6 max-w-3xl space-y-2">
        <LeaseTermPicker label="Contract term" value={weeks} maxWeeks={maxWeeks} onChange={setWeeks} />
        <p className="text-xs text-muted-foreground">The rate is fixed for the whole contract. If you end it early, you pay the termination fee and the discount is corrected to the term you kept.{!freelancer && " You can buy the aircraft out at any time."}</p>
      </div>}
      <div className="mt-6 flex flex-wrap items-center gap-2" role="group" aria-label="Filter by aircraft role">
        {KIND_FILTERS.map(k => (
          <button key={k.value} type="button" aria-pressed={kindFilter === k.value} onClick={() => chooseKind(k.value)} className={`readout rounded-sm border px-3 py-1 text-xs transition-colors ${kindFilter === k.value ? 'border-primary/60 bg-primary/10 text-primary' : 'border-border text-muted-foreground hover:border-primary/40 hover:text-foreground'}`}>{k.label} ({kindCounts[k.value]})</button>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2" role="group" aria-label="Filter by tier">
        <button type="button" onClick={() => setTierFilter(null)} className={`readout rounded-sm border px-3 py-1 text-xs transition-colors ${tierFilter === null ? 'border-amber/60 bg-amber/10 text-amber' : 'border-border text-muted-foreground hover:border-amber/40 hover:text-foreground'}`}>All ({activeTypes.length})</button>
        {tiers.map(tier => (
          <button key={tier} type="button" onClick={() => setTierFilter(tierFilter === tier ? null : tier)} className={`readout rounded-sm border px-3 py-1 text-xs transition-colors ${tierFilter === tier ? 'border-amber/60 bg-amber/10 text-amber' : 'border-border text-muted-foreground hover:border-amber/40 hover:text-foreground'}`}>Tier {tier} ({tierCounts.get(tier)})</button>
        ))}
      </div>
      <AircraftLineUp types={lineUp} onSelect={showCard} />
      <div className="mt-6 grid gap-4 md:grid-cols-3">
        {visibleTypes.map((t) => {
          const leaseRate = leaseWeeklyRate(t.weekly_rate, weeks);
          const afford = canAffordLease(balance, { ...t, weekly_rate: leaseRate });
          const locked = !canAcquireWithLicense(mode, t.tier, career.type_ratings);
          const drawn = hasAircraftArt(t.id);
          const reason = locked ? `Requires Tier ${t.tier} license` : block ?? (fleetFull ? fullText : mode === 'buy' && t.purchase_price <= 0 ? 'Not for sale' : (mode === 'lease' ? !afford : balance < acquisitionDue(mode, t, rentalMultiplier, depositRatio)) ? 'Insufficient funds' : null);
          return (
            <div key={t.id} id={`market-${t.id}`} className={`instrument flex flex-col p-5 transition-shadow ${ringed === t.id ? "ring-2 ring-primary" : ""}`}>
              {drawn && <AircraftProfile typeId={t.id} name={`${t.manufacturer} ${t.model}`} locked={locked} className="-mx-5 -mt-5 rounded-t-md border-b border-border" />}
              <div className={`flex items-center justify-between ${drawn ? "mt-4" : ""}`}>
                <span className="flex items-center gap-2">
                  <span className="readout rounded-sm border border-amber/40 px-2 py-0.5 text-xs text-amber">T{t.tier}</span>
                  {t.unpaved_capable && t.tier >= 4 && <span className="readout rounded-sm border border-amber/60 bg-amber/10 px-2 py-0.5 text-xs font-semibold tracking-wider text-amber" title={`Gravel kit · lands on unpaved runways of at least ${Math.round(t.minimum_runway_ft * 1.1).toLocaleString()} ft · gravel wear charged per gravel take-off or landing`}>GRAVEL KIT</span>}
                  {t.is_freighter && <span className="readout rounded-sm border border-primary/60 bg-primary/10 px-2 py-0.5 text-xs font-semibold tracking-wider text-primary" title="Dedicated freighter · All-Cargo only · freighter terminal">FREIGHTER</span>}
                </span>
                <span className="readout text-xs text-muted-foreground">{t.id}</span>
              </div>
              <h3 className="mt-3 text-xl font-semibold">{t.manufacturer} {t.model}</h3>
              <p className="text-sm text-muted-foreground">{t.engine}</p>
              <dl className="readout mt-4 grid grid-cols-2 gap-y-2 border-y border-border py-3 text-sm">
                {t.is_freighter
                  ? <><dt className="text-muted-foreground">Main deck + hold</dt><dd className="text-right">{t.cargo_kg.toLocaleString()} kg</dd></>
                  : <><dt className="text-muted-foreground">Passengers</dt><dd className="text-right">{t.pax}</dd>
                    <dt className="text-muted-foreground">Belly cargo</dt><dd className="text-right">{t.cargo_kg} kg</dd></>}
                <dt className="text-muted-foreground">Range</dt><dd className="text-right">{t.range_nm} NM</dd>
                <dt className="text-muted-foreground">Cruise</dt><dd className="text-right">{t.cruise_kts} kt</dd>
                <dt className="text-muted-foreground">Surface</dt><dd className="text-right" title={t.unpaved_capable ? "Can use paved and unpaved (gravel, grass) runways" : "Paved runways only"}>{t.unpaved_capable ? "Paved + unpaved" : "Paved only"}</dd>
                <dt className="text-muted-foreground">Min runway</dt><dd className="text-right" title="Shortest runway the airframe may land on or be sent to (missions, dispatch and airport search use the same value). Take-off distance depends on your load and is your responsibility.">{t.minimum_runway_ft.toLocaleString()} ft</dd>
              </dl>
              {mode === "lease" ? <div className="readout mt-4 space-y-1 border-t border-border pt-4 text-sm">
                <div className="flex justify-between"><span className="text-muted-foreground">Contract total (excl. deposit)</span><span>{formatCr(leaseRate * weeks)}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Deposit</span><span>{formatCr(t.security_deposit)}</span></div>
                <div className="flex justify-between"><span className="text-muted-foreground">Weekly rate</span><span className="text-amber">{formatCr(leaseRate)}{leaseTermDiscount(weeks) > 0 ? ` · −${Math.round(leaseTermDiscount(weeks) * 100)}%` : ""}</span></div>
                <div className="flex justify-between font-semibold"><span>Upfront total</span><span className="text-primary">{formatCr(leaseUpfrontCost({ ...t, weekly_rate: leaseRate }))}</span></div>
              </div> : mode === "rent" ? <div className="readout mt-4 space-y-2 border-t border-border pt-4 text-sm"><div className="flex justify-between gap-2"><span className="text-muted-foreground">Single-flight rental</span><span className="text-primary">{formatCr(spotRentalPrice(t.weekly_rate, rentalMultiplier))}</span></div><div className="flex justify-between gap-2"><span className="text-muted-foreground">Refundable deposit</span><span>{formatCr(spotRentalBreakdown(t.weekly_rate, rentalMultiplier, depositRatio).deposit)}</span></div><p className="text-xs text-amber">SPOT RENTAL · 1 FLIGHT</p><p className="text-xs font-semibold text-destructive underline decoration-1 underline-offset-2">Fee lost if the flight is not completed (cancel, crash, auto-cancel)</p></div> : <div className="readout mt-4 border-t border-border pt-4"><p className="text-xs text-muted-foreground">Purchase price · no weekly lease</p><p className="mt-2 text-xl text-primary">{formatCr(t.purchase_price)}</p></div>}
              <Button className="mt-5" title={reason ?? undefined} disabled={reason !== null} onClick={() => { setPurchasing(t.id); setRegistration(""); setDelivery(null); }}>{reason ?? (mode === 'lease' ? 'Lease aircraft' : mode === 'rent' ? 'Rent for 1 Flight' : 'Buy aircraft')}</Button>
            </div>
          );
        })}
      </div>
      {purchasing && purchaseType && <AcquisitionConfirmation mode={mode} aircraft={purchaseType} rentalMultiplier={rentalMultiplier} depositRatio={depositRatio} warmupHours={warmupHours} warmups={warmups} home={c.home_base_icao} weeks={weeks} balance={balance} registration={registration} rule={rule} busy={busy !== null} block={busy ? null : confirmationBlock} onRegistration={setRegistration} delivery={delivery} onDelivery={setDelivery} onClose={() => setPurchasing(null)} onConfirm={() => void confirmAcquisition()} />}
    </AppShell>
  );
}
