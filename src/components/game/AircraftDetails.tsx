import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { toast } from 'sonner';
import { aircraftFinanceQuery, registrationRulesQuery } from '@/lib/fleet';
import { companyQuery } from '@/lib/game';
import { FREELANCER_DEFAULTS, freelancerQuery, isFreelancer } from '@/lib/freelancer';
import { matchesRegistrationRule, normalizeRegistration, registrationRule } from '@/lib/registration-rules';
import { buyoutLease, leaseAction, quoteLeaseBuyout, quoteLeaseTermination, terminateLeaseEarly, type LeaseTerminationQuote } from '@/lib/fleet.functions';
import { displayTerminology } from '@/lib/display-terminology';
import { aircraftProfit, renewalRate } from '@/lib/fleet-rules';
import { leaseTermDiscount } from '@/lib/lease-terms';
import { LeaseTermPicker } from './LeaseTermPicker';
import { formatCr } from '@/lib/rules';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { OwnershipPanel } from './OwnershipPanel';
import { AircraftHistory } from './AircraftHistory';

export function AircraftDetails({ aircraft, registration, renewalDiscount, baseRate, onClose }: { aircraft: string; registration: string; renewalDiscount: number; baseRate: number; onClose: () => void }) {
  const { data: f, isPending, error } = useQuery(aircraftFinanceQuery(aircraft));
  const qc = useQueryClient();
  const action = useServerFn(leaseAction);
  const [weeks, setWeeks] = useState(4);
  const [busy, setBusy] = useState(false);
  const [confirmReturn, setConfirmReturn] = useState(false);
  const getBuyout = useServerFn(quoteLeaseBuyout);
  const [confirmBuyout, setConfirmBuyout] = useState(false);
  // CR-66: optional new registration at buyout. Rules + company come from cache (no refetch on open: staleTime Infinity here).
  const buy = useServerFn(buyoutLease);
  const [newRegistration, setNewRegistration] = useState('');
  const { data: company } = useQuery({ ...companyQuery, staleTime: Infinity }); // cached by the page, no request on open
  const freelancer = isFreelancer(company);
  const { data: freelance } = useQuery({ ...freelancerQuery, enabled: freelancer });
  const maxWeeks = freelancer ? (freelance ?? FREELANCER_DEFAULTS).max_lease_weeks : 26;
  const { data: rules } = useQuery({ ...registrationRulesQuery, enabled: confirmBuyout });
  const rule = rules ? registrationRule(rules, company?.home_base?.country ?? undefined) : null;
  const wantedRegistration = normalizeRegistration(newRegistration);
  const registrationInvalid = wantedRegistration !== '' && wantedRegistration !== registration && !!rule && !matchesRegistrationRule(rule, wantedRegistration);
  const expiredLease = !!f && f.ownership === 'LEASED' && !f.returned_at && Date.now() >= Date.parse(f.ends_at);
  // CR-131: buyout also during the contract. The quote is read on click there, so opening the card costs no extra request.
  const [showBuyout, setShowBuyout] = useState(false);
  const { data: buyout, isFetching: buyoutLoading, error: buyoutError } = useQuery({ queryKey: ['lease-buyout-quote', aircraft], queryFn: () => getBuyout({ data: { aircraft } }), enabled: (expiredLease || (showBuyout && f?.ownership === 'LEASED' && !f.returned_at)) && !freelancer, staleTime: 5 * 60_000, refetchOnWindowFocus: false });
  const renewalWeekly = Math.round(renewalRate(baseRate, renewalDiscount) * (1 - leaseTermDiscount(weeks)) * 100) / 100;
  const quoteTermination = useServerFn(quoteLeaseTermination);
  const terminate = useServerFn(terminateLeaseEarly);
  const [termination, setTermination] = useState<LeaseTerminationQuote | null>(null);
  async function prepareTermination() {
    setBusy(true);
    try {
      const quote = await quoteTermination({ data: { aircraft } });
      setTermination(quote);
    } catch (e) { toast.error(displayTerminology(e instanceof Error ? e.message : 'Unable to prepare termination')); }
    finally { setBusy(false); }
  }
  async function confirmTermination() {
    if (busy || !termination) return;
    setBusy(true);
    try {
      const result = await terminate({ data: { aircraft } });
      setTermination(null);
      await qc.invalidateQueries();
      toast.success(`Lease terminated · ${formatCr(Number(result.net_refund ?? result.refund + Number(result.rent_refund ?? 0)))} refunded · ${formatCr(result.penalty + Number(result.term_adjustment ?? 0))} fee`);
    } catch (e) { toast.error(displayTerminology(e instanceof Error ? e.message : 'Lease termination failed')); setTermination(null); }
    finally { setBusy(false); }
  }
  async function confirmBuyoutNow() {
    if (busy || registrationInvalid) return;
    setBusy(true);
    try {
      const changed = wantedRegistration !== '' && wantedRegistration !== registration;
      const result = await buy({ data: { aircraft, ...(changed ? { registration: wantedRegistration } : {}) } });
      await qc.invalidateQueries();
      toast.success(changed && result.registration ? `${registration} bought out · now owned as ${result.registration}` : `${registration} bought out · now owned`);
      setConfirmBuyout(false); setNewRegistration('');
      onClose();
    } catch (e) { toast.error(displayTerminology(e instanceof Error ? e.message : 'Buyout failed')); }
    finally { setBusy(false); }
  }
  async function manage(kind: 'renew' | 'return' | 'buyout') {
    setBusy(true);
    try {
      await action({ data: { action: kind, aircraft, weeks } });
      await qc.invalidateQueries();
      toast.success(kind === 'renew' ? 'Lease renewed' : kind === 'buyout' ? `${registration} bought out · now owned` : 'Aircraft returned — deposit refunded');
      setConfirmReturn(false); setConfirmBuyout(false);
      if (kind !== 'renew') onClose();
    } catch (e) { toast.error(displayTerminology(e instanceof Error ? e.message : 'Lease action failed')); }
    finally { setBusy(false); }
  }
  const operating = f ? Number(f.fuel) + Number(f.airport) + Number(f.handling) + Number(f.maintenance) + Number(f.rental_paid ?? 0) + Number(f.termination_fee ?? 0) + Number(f.insurance ?? 0) : 0;
  const profit = f ? aircraftProfit(Number(f.revenue), operating, Number(f.lease_accrued)) : 0;
  const buyoutPanel = buyout ? <div className="readout space-y-1 rounded border border-amber/40 bg-amber/5 p-3 text-xs">
            <p className="text-sm text-amber">Buy out this airframe</p>
            <div className="flex justify-between"><span>Depreciated value ({Math.round(Number(buyout.airframe_hours))} h)</span><span>{formatCr(Number(buyout.depreciated_value))}</span></div>
            <div className="flex justify-between"><span>Loyalty discount ({buyout.paid_weeks} paid weeks)</span><span>−{(Number(buyout.loyalty_pct) * 100).toFixed(1)}%</span></div>
            <div className="flex justify-between"><span>Deposit credited</span><span>−{formatCr(Number(buyout.deposit))}</span></div>
            <div className="flex justify-between font-semibold"><span>Cash due</span><span className="text-primary">{formatCr(Number(buyout.cash_due))}</span></div>
            {!expiredLease && <p className="text-muted-foreground">The lease ends today without a termination fee. Rent already paid for the current week is not refunded.</p>}
            {confirmBuyout ? <div className="space-y-2 pt-2">
              <label className="block text-xs">New registration (optional)
                <Input aria-label="New registration" disabled={busy} className="mt-1 readout" maxLength={12} placeholder={registration} value={newRegistration} onChange={e => setNewRegistration(e.target.value.toUpperCase())} />
              </label>
              <p className={`text-xs ${registrationInvalid ? 'text-destructive' : 'text-muted-foreground'}`}>{rule ? `${rule.prefix}${rule.suffix_pattern}` : 'Country format of your HQ'} · Leave empty to keep {registration}. One-time change at buyout, free of charge; {registration} stays reserved for this airframe's history.</p>
              <div className="flex gap-2"><Button disabled={busy || registrationInvalid} onClick={() => void confirmBuyoutNow()}>Confirm buyout</Button><Button variant="outline" disabled={busy} onClick={() => { setConfirmBuyout(false); setNewRegistration(''); }}>Cancel</Button></div>
            </div> : <Button variant="outline" disabled={busy} onClick={() => setConfirmBuyout(true)} className="mt-2 w-full border-amber/60 text-amber">Buy out aircraft</Button>}
          </div> : null;
  return <Dialog open onOpenChange={(open) => { if (!open && !busy) { if (termination) setTermination(null); else onClose(); } }}>
    {!termination ? <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
      <DialogTitle>{registration}</DialogTitle>
      <DialogDescription>Aircraft financial performance & agreement</DialogDescription>
      {isPending && <p>Loading aircraft accounts…</p>}
      {error && <p role="alert" className="text-destructive">{error.message}</p>}
      {f && <>
        <p className="text-sm text-muted-foreground">{f.flights} completed flights · Lifetime totals</p>
        <dl className="readout space-y-2 text-sm">
          {[["Flight revenue (pax + cargo)", f.revenue], ["Fuel", -Number(f.fuel)], ["Airport fees", -Number(f.airport)], ["Handling", -Number(f.handling)], ["Maintenance reserve", -Number(f.maintenance)], ["Lease expense accrued", -Number(f.lease_accrued)], ["Total costs accrued", -(operating + Number(f.lease_accrued))]].map(([label, value]) => <div key={String(label)} className="flex justify-between gap-4"><dt>{label}</dt><dd className="shrink-0">{formatCr(Number(value))}</dd></div>)}
          {f.ownership === 'RENTAL' && <div className="flex justify-between gap-4"><dt>Single-flight rental</dt><dd>{formatCr(-Number(f.rental_paid ?? 0))}</dd></div>}
          {Number(f.insurance ?? 0) > 0 && <div className="flex justify-between gap-4"><dt>Lessor hull insurance</dt><dd className="shrink-0">{formatCr(-Number(f.insurance))}</dd></div>}
          {Number(f.termination_fee) > 0 && <div className="flex justify-between gap-4"><dt>Early termination fee</dt><dd className="text-destructive">{formatCr(-Number(f.termination_fee))}</dd></div>}
          <div className="flex justify-between gap-4 border-t border-border pt-3 font-semibold"><dt>Net profit / loss</dt><dd className={profit >= 0 ? 'text-primary' : 'text-destructive'}>{formatCr(profit)}</dd></div>
        </dl>
        <dl className="readout grid grid-cols-2 gap-2 border-t border-border pt-4 text-xs">
          <dt>Daily lease allocation</dt><dd className="text-right">{formatCr(Number(f.daily_lease))} / day</dd>
          <dt>Lease payments posted</dt><dd className="text-right">{formatCr(Number(f.lease_paid))}</dd>
          <dt>Cash result (excl. deposit)</dt><dd className="text-right">{formatCr(Number(f.revenue) - operating - Number(f.lease_paid))}</dd>
          <dt>{f.returned_at ? 'Deposit refunded (net)' : 'Refundable deposit held'}</dt><dd className="text-right">{formatCr(Number(f.deposit) - (f.returned_at ? Number(f.termination_fee ?? 0) : 0))}</dd>
          {f.ownership === 'RENTAL' ? <><dt>Agreement</dt><dd className="text-right text-amber">SPOT RENTAL · 1 FLIGHT</dd></> : f.ownership === "OWNED" ? <><dt>Owned aircraft · asset value</dt><dd className="text-right">{formatCr(Number(f.asset_value))}</dd></> : <><dt>Contract term</dt><dd className="text-right">{f.term_weeks} {f.term_weeks === 1 ? 'week' : 'weeks'}</dd>
          <dt>Contract ends</dt><dd className="text-right">{new Date(f.ends_at).toLocaleString('en-US')}</dd>
          {f.ended_at && <><dt>Terminated early</dt><dd className="text-right">{new Date(f.ended_at).toLocaleString('en-US')}</dd></>}</>}
        </dl>
        {f.history && <AircraftHistory history={f.history} />}
        {f.ownership === 'RENTAL' ? <p className="text-xs text-amber">{f.returned_at ? 'Rental returned' : 'Automatically returned after completion or cancellation'} · no weekly payments</p> : f.ownership === "OWNED" ? <>{<p className="text-xs text-primary">Owned outright · no lease payments, no lessor insurance</p>}{f.ownership_terms && !f.returned_at && <OwnershipPanel aircraft={aircraft} registration={registration} terms={f.ownership_terms} onSold={onClose} />}</> : f.returned_at ? <p className="text-muted-foreground">Aircraft returned</p> : Date.now() >= Date.parse(f.ends_at) ? <div className="space-y-3 border-t border-border pt-4">
          <p className="text-sm text-amber">Contract expired · Dispatch suspended</p>
          <LeaseTermPicker label="Renewal term" value={weeks} maxWeeks={maxWeeks} disabled={busy} onChange={setWeeks} />
          <p className="readout text-xs">Renewal: {formatCr(renewalWeekly)} / week · {(renewalDiscount * 100).toFixed(0)}% renewal{leaseTermDiscount(weeks) > 0 ? ` + ${Math.round(leaseTermDiscount(weeks) * 100)}% term` : ''} discount</p>
          <Button disabled={busy || weeks > maxWeeks} onClick={() => manage('renew')} className="w-full">Renew lease</Button>
          {!freelancer && buyoutPanel}
          {confirmReturn ? <div className="space-y-2"><p className="text-sm">Return this aircraft and release {formatCr(Number(f.deposit))}?</p>{Number(f.ownership_terms?.return_condition?.amount ?? 0) > 0 && <p className="text-xs text-destructive">Lessor return condition: overdue {f.ownership_terms?.return_condition?.overdue_kind}-check — {formatCr(Number(f.ownership_terms?.return_condition?.amount))} will be deducted.</p>}<div className="flex gap-2"><Button variant="destructive" disabled={busy} onClick={() => manage('return')}>Confirm return</Button><Button variant="outline" onClick={() => setConfirmReturn(false)}>Keep aircraft</Button></div></div> : <Button variant="outline" disabled={busy} onClick={() => setConfirmReturn(true)} className="w-full">Return aircraft & recover deposit</Button>}
        </div> : <div className="space-y-3 border-t border-border pt-4"><p className="text-xs text-muted-foreground">Weekly rate: {formatCr(Number(f.weekly_rate))} · Full deposit return or renewal available at expiry</p>{f.ownership_terms && <p className="text-xs text-muted-foreground">Lessor terms: hull insurance {Math.round(Number(f.ownership_terms.lease_hull_insurance_pct ?? 0) * 100)}% of flight revenue · Maintenance Bay discount {Math.round(Number(f.ownership_terms.bay_discount) * 100)}% (owned aircraft get more)</p>}{!freelancer && (buyoutPanel ?? <Button variant="outline" className="w-full border-amber/60 text-amber" disabled={busy || buyoutLoading} onClick={() => setShowBuyout(true)}>{buyoutLoading ? 'Preparing buyout quote…' : 'Buy out this aircraft'}</Button>)}{buyoutError && showBuyout && <p role="alert" className="text-xs text-destructive">{displayTerminology(buyoutError.message)}</p>}<Button variant="outline" className="w-full" disabled={busy} onClick={() => void prepareTermination()}>Terminate Lease Early</Button></div>}
      </>}
    </DialogContent> :
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg" onEscapeKeyDown={(e) => { if (busy) e.preventDefault(); }} onInteractOutside={(e) => { if (busy) e.preventDefault(); }}>
        <DialogTitle>Terminate Lease Early · {registration}</DialogTitle>
        <DialogDescription>This decision is final. The aircraft is returned immediately, and all future weekly payments stop. Whole unused days of the already-paid current week are refunded pro rata; the day in progress counts as used.</DialogDescription>
        {termination && <><dl className="readout space-y-3 text-sm">
          <div className="flex justify-between gap-4"><dt>Deposit paid</dt><dd className="shrink-0">{formatCr(termination.deposit)}</dd></div>
          <div className="flex justify-between gap-4"><dt>Termination fee ({(termination.penalty_rate * 100).toFixed(0)}%)</dt><dd className="shrink-0 text-destructive">−{formatCr(termination.penalty)}</dd></div>
          {Number(termination.term_adjustment ?? 0) > 0 && <div className="flex justify-between gap-4"><dt>Term discount correction<span className="block text-xs text-muted-foreground">Kept {termination.kept_weeks} of {termination.term_weeks} weeks: {Math.round(Number(termination.earned_discount) * 100)}% instead of {Math.round(Number(termination.term_discount) * 100)}%</span></dt><dd className="shrink-0 text-destructive">−{formatCr(Number(termination.term_adjustment))}</dd></div>}
          <div className="flex justify-between gap-4"><dt>Deposit refund</dt><dd className="shrink-0 text-primary">+{formatCr(termination.refund)}</dd></div>
          {Number(termination.rent_refund ?? 0) > 0 && <div className="flex justify-between gap-4"><dt>Unused rent refund ({termination.remaining_days} {termination.remaining_days === 1 ? 'day' : 'days'} of 7)</dt><dd className="shrink-0 text-primary">+{formatCr(Number(termination.rent_refund))}</dd></div>}
          {Number(termination.return_condition ?? 0) > 0 && <div className="flex justify-between gap-4"><dt>Lessor return condition (overdue MRO)</dt><dd className="shrink-0 text-destructive">−{formatCr(Number(termination.return_condition))}</dd></div>}
          <div className="flex justify-between gap-4"><dt>Current balance</dt><dd className="shrink-0">{formatCr(termination.balance_before)}</dd></div>
          <div className="flex justify-between gap-4 border-t border-border pt-3 font-semibold"><dt>Balance after termination</dt><dd className="shrink-0 text-primary">{formatCr(termination.balance_after)}</dd></div>
        </dl><p className="text-xs text-muted-foreground">Due obligations are included. Final balance reflects any new obligations due at confirmation.</p></>}
        <div className="flex flex-wrap justify-end gap-2"><Button variant="outline" disabled={busy} onClick={() => setTermination(null)}>Keep aircraft</Button><Button variant="destructive" disabled={busy || !termination} onClick={() => void confirmTermination()}>{busy ? 'Returning aircraft…' : 'Confirm termination'}</Button></div>
      </DialogContent>}
  </Dialog>;
}
