import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { Award, RefreshCw, ShoppingCart } from 'lucide-react';
import { toast } from 'sonner';
import { aircraftFinanceQuery } from '@/lib/fleet';
import { LEASE_TERMS, progressiveLeaseRate, leaseAction, quoteLeaseBuyout, quoteLeaseTermination, terminateLeaseEarly, type LeaseTerminationQuote } from '@/lib/fleet.functions';
import { displayTerminology } from '@/lib/display-terminology';
import { aircraftProfit } from '@/lib/fleet-rules';
import { formatCr } from '@/lib/rules';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';

export function AircraftDetails({ aircraft, registration, baseRate, onClose }: { aircraft: string; registration: string; renewalDiscount: number; baseRate: number; onClose: () => void }) {
  const { data: f, isPending, error } = useQuery(aircraftFinanceQuery(aircraft));
  const qc = useQueryClient();
  const action = useServerFn(leaseAction);
  const [weeks, setWeeks] = useState(4);
  const [busy, setBusy] = useState(false);
  const [confirmReturn, setConfirmReturn] = useState(false);
  const [confirmBuyout, setConfirmBuyout] = useState(false);
  const getBuyout = useServerFn(quoteLeaseBuyout);
  const expiredLease = !!f && f.ownership === 'LEASED' && !f.returned_at && Date.now() >= Date.parse(f.ends_at);
  const buyoutQuery = useQuery({
    queryKey: ['lease-buyout-quote', aircraft],
    queryFn: () => getBuyout({ data: { aircraft } }),
    enabled: expiredLease,
    staleTime: 5 * 60_000,
    refetchInterval: false,
    refetchOnWindowFocus: false,
  });
  const buyout = buyoutQuery.data;
  // Do not infer catalogue price from a historical weekly rate.
  const renewalWeeklyRate = buyout ? progressiveLeaseRate(buyout.catalog_price, weeks, baseRate) : null;
  const renewalTotalCost = renewalWeeklyRate === null ? null : Math.round(renewalWeeklyRate * weeks * 100) / 100;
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
      toast.success(`Lease terminated · ${formatCr(result.refund)} refunded · ${formatCr(result.penalty)} fee`);
    } catch (e) { toast.error(displayTerminology(e instanceof Error ? e.message : 'Lease termination failed')); setTermination(null); }
    finally { setBusy(false); }
  }
  async function manage(kind: 'renew' | 'return' | 'buyout') {
    if (busy) return;
    setBusy(true);
    try {
      await action({ data: { action: kind, aircraft, ...(kind === 'renew' ? { weeks } : {}) } });
      await qc.invalidateQueries();
      toast.success(kind === 'renew' ? `Lease renewed for ${weeks} weeks` : kind === 'buyout' ? `Airframe ${registration} bought out · Welcome to permanent fleet!` : 'Aircraft returned — deposit refunded');
      setConfirmReturn(false);
      setConfirmBuyout(false);
      if (kind === 'buyout' || kind === 'return') onClose();
    } catch (e) { toast.error(displayTerminology(e instanceof Error ? e.message : 'Lease action failed')); void buyoutQuery.refetch(); }
    finally { setBusy(false); }
  }
  const operating = f ? Number(f.fuel) + Number(f.airport) + Number(f.handling) + Number(f.maintenance) + Number(f.rental_paid ?? 0) + Number(f.termination_fee ?? 0) : 0;
  const profit = f ? aircraftProfit(Number(f.revenue), operating, Number(f.lease_accrued)) : 0;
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
          {Number(f.termination_fee) > 0 && <div className="flex justify-between gap-4"><dt>Early termination fee</dt><dd className="text-destructive">{formatCr(-Number(f.termination_fee))}</dd></div>}
          <div className="flex justify-between gap-4 border-t border-border pt-3 font-semibold"><dt>Net profit / loss</dt><dd className={profit >= 0 ? 'text-primary' : 'text-destructive'}>{formatCr(profit)}</dd></div>
        </dl>
        <dl className="readout grid grid-cols-2 gap-2 border-t border-border pt-4 text-xs">
          <dt>Daily lease allocation</dt><dd className="text-right">{formatCr(Number(f.daily_lease))} / day</dd>
          <dt>Lease payments posted</dt><dd className="text-right">{formatCr(Number(f.lease_paid))}</dd>
          <dt>Cash result (excl. deposit)</dt><dd className="text-right">{formatCr(Number(f.revenue) - operating - Number(f.lease_paid))}</dd>
          <dt>{f.returned_at ? 'Deposit refunded (net)' : 'Refundable deposit held'}</dt><dd className="text-right">{formatCr(Number(f.deposit) - (f.returned_at ? Number(f.termination_fee ?? 0) : 0))}</dd>
          {f.ownership === 'RENTAL' ? <><dt>Agreement</dt><dd className="text-right text-amber">SPOT RENTAL · 1 FLIGHT</dd></> : f.ownership === "OWNED" ? <><dt>Owned aircraft · asset value</dt><dd className="text-right">{formatCr(Number(f.asset_value))}</dd></> : <><dt>Contract term</dt><dd className="text-right">{f.term_weeks} weeks</dd>
          <dt>Contract ends</dt><dd className="text-right">{new Date(f.ends_at).toLocaleString('en-US')}</dd>
          {f.ended_at && <><dt>Terminated early</dt><dd className="text-right">{new Date(f.ended_at).toLocaleString('en-US')}</dd></>}</>}
        </dl>
        {f.ownership === 'RENTAL' ? <p className="text-xs text-amber">{f.returned_at ? 'Rental returned' : 'Automatically returned after completion or cancellation'} · no weekly payments</p> : f.ownership === "OWNED" ? <p className="text-xs text-primary">Owned outright · no lease payments</p> : f.returned_at ? <p className="text-muted-foreground">Aircraft returned</p> : Date.now() >= Date.parse(f.ends_at) ? <div className="space-y-3 border-t border-border pt-4">
          <p className="text-sm text-amber">Contract expired · Dispatch suspended</p>
          <p className="text-xs uppercase text-muted-foreground">Renewal term</p>
          <div className="grid grid-cols-4 gap-1.5">{LEASE_TERMS.map(term => <Button key={term.weeks} variant="outline" size="sm" disabled={busy} aria-pressed={weeks === term.weeks} onClick={() => { setWeeks(term.weeks); setConfirmBuyout(false); }} className={`px-1 text-xs ${weeks === term.weeks ? 'border-primary bg-primary/20 text-primary' : ''}`}>{term.label}</Button>)}</div>
          {renewalWeeklyRate !== null && renewalTotalCost !== null && <dl className="readout space-y-2 text-xs"><div className="flex justify-between gap-4"><dt>Total commitment</dt><dd>{formatCr(renewalTotalCost)}</dd></div><div className="flex justify-between gap-4"><dt>Weekly rate · Due today</dt><dd>{formatCr(renewalWeeklyRate)} / week</dd></div></dl>}
          <Button disabled={busy || renewalWeeklyRate === null || !buyout?.is_expired} onClick={() => void manage('renew')} className="w-full"><RefreshCw className="h-3.5 w-3.5" />Renew Lease{renewalWeeklyRate !== null ? ` · ${formatCr(renewalWeeklyRate)}` : ''}</Button>
          {buyoutQuery.isPending && <p className="text-xs text-muted-foreground">Loading lease valuation…</p>}
          {buyoutQuery.error && <div role="alert" className="space-y-2 text-xs text-destructive"><p>{displayTerminology(buyoutQuery.error.message)}</p><Button variant="outline" size="sm" disabled={busy || buyoutQuery.isFetching} onClick={() => void buyoutQuery.refetch()}>Retry valuation</Button></div>}
          {buyout && <section className="space-y-3 border-y border-primary/40 py-4">
            <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="flex items-center gap-1.5 text-sm font-semibold text-primary"><Award className="h-4 w-4" />Buy Out Airframe</h3><span className="readout text-xs text-amber">{buyout.airframe_hours.toFixed(1)} FH</span></div>
            <dl className="readout space-y-2 text-xs">
              <div className="flex justify-between gap-4"><dt>Catalog base price</dt><dd className="shrink-0">{formatCr(buyout.catalog_price)}</dd></div>
              <div className="flex justify-between gap-4"><dt>Market depreciation (FH)</dt><dd className="shrink-0">−{formatCr(buyout.catalog_price - buyout.depreciated_value)}</dd></div>
              <div className="flex justify-between gap-4"><dt>Market value after FH</dt><dd className="shrink-0">{formatCr(buyout.depreciated_value)}</dd></div>
              <div className="flex justify-between gap-4 text-primary"><dt>Lessor loyalty discount ({(buyout.loyalty_discount_pct * 100).toFixed(1)}%) · {buyout.total_leased_weeks}w</dt><dd className="shrink-0">−{formatCr(buyout.loyalty_discount_amount)}</dd></div>
              <div className="flex justify-between gap-4 text-amber"><dt>Security deposit credited</dt><dd className="shrink-0">−{formatCr(buyout.deposit_credited)}</dd></div>
              <div className="flex justify-between gap-4 border-t border-border pt-2 font-semibold"><dt>Cash required for buyout</dt><dd className="shrink-0 text-primary">{formatCr(buyout.cash_due)}</dd></div>
            </dl>
            {!buyout.can_afford && <p className="text-xs text-destructive">Insufficient funds · {formatCr(Math.max(0, buyout.cash_due - buyout.company_balance))} needed</p>}
            {confirmBuyout ? <div className="space-y-2"><p className="text-xs text-amber">Buy {registration} for {formatCr(buyout.cash_due)}? The deposit is credited, and future lease payments stop.</p><div className="flex gap-2"><Button disabled={busy || !buyout.can_afford || !buyout.is_expired} onClick={() => void manage('buyout')} className="flex-1">Confirm Buyout</Button><Button variant="outline" disabled={busy} onClick={() => setConfirmBuyout(false)}>Cancel</Button></div></div> : <Button variant="outline" disabled={busy || !buyout.can_afford || !buyout.is_expired} onClick={() => { setConfirmBuyout(true); setConfirmReturn(false); }} className="w-full border-primary/60 text-primary hover:bg-primary/20"><ShoppingCart className="h-3.5 w-3.5" />Buy Out Airframe · {formatCr(buyout.cash_due)}</Button>}
          </section>}
          {confirmReturn ? <div className="space-y-2"><p className="text-sm">Return this aircraft and release {formatCr(Number(f.deposit))}?</p><div className="flex gap-2"><Button variant="destructive" disabled={busy} onClick={() => void manage('return')}>Confirm return</Button><Button variant="outline" disabled={busy} onClick={() => setConfirmReturn(false)}>Keep aircraft</Button></div></div> : <Button variant="outline" disabled={busy} onClick={() => { setConfirmReturn(true); setConfirmBuyout(false); }} className="w-full">Return aircraft & recover deposit</Button>}
        </div> : <div className="space-y-3 border-t border-border pt-4"><p className="text-xs text-muted-foreground">Weekly rate: {formatCr(Number(f.weekly_rate))} · Full deposit return or renewal available at expiry</p><Button variant="outline" className="w-full" disabled={busy} onClick={() => void prepareTermination()}>Terminate Lease Early</Button></div>}
      </>}
    </DialogContent> :
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg" onEscapeKeyDown={(e) => { if (busy) e.preventDefault(); }} onInteractOutside={(e) => { if (busy) e.preventDefault(); }}>
        <DialogTitle>Terminate Lease Early · {registration}</DialogTitle>
        <DialogDescription>This decision is final. The aircraft is returned immediately, and all future weekly payments stop. The already-paid current week is not refunded.</DialogDescription>
        {termination && <><dl className="readout space-y-3 text-sm">
          <div className="flex justify-between gap-4"><dt>Deposit paid</dt><dd className="shrink-0">{formatCr(termination.deposit)}</dd></div>
          <div className="flex justify-between gap-4"><dt>Termination fee ({(termination.penalty_rate * 100).toFixed(0)}%)</dt><dd className="shrink-0 text-destructive">−{formatCr(termination.penalty)}</dd></div>
          <div className="flex justify-between gap-4"><dt>Deposit refund</dt><dd className="shrink-0 text-primary">+{formatCr(termination.refund)}</dd></div>
          <div className="flex justify-between gap-4"><dt>Current balance</dt><dd className="shrink-0">{formatCr(termination.balance_before)}</dd></div>
          <div className="flex justify-between gap-4 border-t border-border pt-3 font-semibold"><dt>Balance after termination</dt><dd className="shrink-0 text-primary">{formatCr(termination.balance_after)}</dd></div>
        </dl><p className="text-xs text-muted-foreground">Due obligations are included. Final balance reflects any new obligations due at confirmation.</p></>}
        <div className="flex flex-wrap justify-end gap-2"><Button variant="outline" disabled={busy} onClick={() => setTermination(null)}>Keep aircraft</Button><Button variant="destructive" disabled={busy || !termination} onClick={() => void confirmTermination()}>{busy ? 'Returning aircraft…' : 'Confirm termination'}</Button></div>
      </DialogContent>}
  </Dialog>;
}
