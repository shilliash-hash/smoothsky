import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { toast } from 'sonner';
import { retrofitAircraft, sellAircraftToBroker, setAircraftNickname, type OwnershipTerms } from '@/lib/fleet.functions';
import { displayTerminology } from '@/lib/display-terminology';
import { privateHangarQuery } from '@/lib/private-hangar';
import { formatCr } from '@/lib/rules';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

const pct = (v: number | undefined) => `${Math.round(Number(v ?? 0) * 1000) / 10}%`;

/** CR-48: owned-aircraft privileges. Data comes from aircraft_finance (already loaded by the modal): no extra queries. */
export function OwnershipPanel({ aircraft, registration, terms, onSold }: { aircraft: string; registration: string; terms: OwnershipTerms; onSold: () => void }) {
  const qc = useQueryClient();
  const sell = useServerFn(sellAircraftToBroker);
  const retrofit = useServerFn(retrofitAircraft);
  const rename = useServerFn(setAircraftNickname);
  const { data: hangar } = useQuery(privateHangarQuery); // CR-138: the private aircraft is sold only from the profile
  const isPrivate = hangar?.aircraft?.id === aircraft;
  const [busy, setBusy] = useState(false);
  const [confirmSale, setConfirmSale] = useState(false);
  const [confirmRetrofit, setConfirmRetrofit] = useState(false);
  const [name, setName] = useState(terms.nickname ?? '');
  async function run<T>(fn: () => Promise<T>, done: (r: T) => string, invalidate: 'all' | 'aircraft') {
    setBusy(true);
    try {
      const r = await fn();
      // Targeted invalidation: only this aircraft's accounts (and fleet/balance after cash moves).
      if (invalidate === 'all') await Promise.all([qc.invalidateQueries({ queryKey: ['aircraft-finance', aircraft] }), qc.invalidateQueries({ queryKey: ['fleet-overview'] }), qc.invalidateQueries({ queryKey: ['company-results'] })]);
      else await Promise.all([qc.invalidateQueries({ queryKey: ['aircraft-finance', aircraft] }), qc.invalidateQueries({ queryKey: ['fleet-overview'] })]);
      toast.success(done(r));
      return r;
    } catch (e) { toast.error(displayTerminology(e instanceof Error ? e.message : 'Action failed')); return null; }
    finally { setBusy(false); setConfirmSale(false); setConfirmRetrofit(false); }
  }
  const nameValid = name.trim() === '' || /^[A-Za-z0-9][A-Za-z0-9 .'-]{0,23}$/.test(name.trim());
  return <div className="space-y-4 border-t border-border pt-4 text-sm">
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">Aircraft name (optional, shown in your Fleet)</p>
      <div className="flex gap-2">
        <Input aria-label="Aircraft name" maxLength={24} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Spirit of Gdansk" />
        <Button variant="outline" disabled={busy || !nameValid || name.trim() === (terms.nickname ?? '')} onClick={() => void run(() => rename({ data: { aircraft, nickname: name } }), (n) => n ? `${registration} named “${n}”` : 'Name removed', 'aircraft')}>Save</Button>
      </div>
      {!nameValid && <p className="text-xs text-destructive">1–24 letters, digits, spaces, dots, apostrophes or hyphens</p>}
    </div>
    <dl className="readout grid grid-cols-2 gap-2 text-xs">
      <dt>Book value (acquisition basis)</dt><dd className="text-right">{formatCr(Number(terms.book_value ?? 0))}</dd>
      <dt>Market value (catalogue)</dt><dd className="text-right">{formatCr(Number(terms.market_value ?? 0))}</dd>
      <dt>Maintenance Bay discount</dt><dd className="text-right text-primary">{pct(terms.bay_discount)}</dd>
      <dt>Lessor hull insurance</dt><dd className="text-right text-primary">None · owned</dd>
    </dl>
    <div className="readout space-y-1 rounded border border-primary/40 bg-primary/5 p-3 text-xs">
      <p className="text-sm text-primary">Winglets / avionics retrofit</p>
      {terms.retrofit_at ? <p>Installed {new Date(terms.retrofit_at).toLocaleDateString('en-US')} · fuel −{pct(terms.retrofit_fuel_discount)} on every uplift</p> : <>
        <p>One-time upgrade: fuel −{pct(terms.retrofit_fuel_discount)} on every uplift for this airframe. Stays with the aircraft if sold; not refunded.</p>
        {confirmRetrofit ? <div className="flex gap-2 pt-2"><Button disabled={busy} onClick={() => void run(() => retrofit({ data: { aircraft } }), (r) => `Retrofit installed · ${formatCr(r.cost)}`, 'all')}>Confirm {formatCr(Number(terms.retrofit_cost ?? 0))}</Button><Button variant="outline" onClick={() => setConfirmRetrofit(false)}>Cancel</Button></div>
          : <Button variant="outline" disabled={busy} className="mt-2 w-full" onClick={() => setConfirmRetrofit(true)}>Install retrofit · {formatCr(Number(terms.retrofit_cost ?? 0))}</Button>}
      </>}
    </div>
    {isPrivate ? <p className="rounded border border-amber/40 bg-amber/5 p-3 text-xs">This is your private aircraft. Only you can fly it. Sell it from your <Link to="/profile" className="text-primary underline">Profile</Link>: the money goes to your private account, not to the company.</p>
    : <div className="readout space-y-1 rounded border border-amber/40 bg-amber/5 p-3 text-xs">
      <p className="text-sm text-amber">Sell to SmoothSky Aircraft Brokers</p>
      <div className="flex justify-between"><span>Offer rate</span><span>{pct(terms.buyback_factor)} of value</span></div>
      <div className="flex justify-between"><span>C-check {terms.c_check_current ? 'current' : 'overdue'} · D-check {terms.d_check_current ? 'current' : 'overdue'}</span><span>{terms.c_check_current || terms.d_check_current ? 'bonus included' : 'no bonus'}</span></div>
      {Number(terms.overdue_deduction ?? 0) > 0 && <div className="flex justify-between text-destructive"><span>Overdue {terms.overdue_kind}-check deduction</span><span>−{formatCr(Number(terms.overdue_deduction))}</span></div>}
      <div className="flex justify-between font-semibold"><span>Instant payout</span><span className="text-primary">{formatCr(Number(terms.buyback_payout ?? 0))}</span></div>
      {terms.buyback_blocked ? <p className="pt-1 text-muted-foreground">{terms.buyback_blocked}</p>
        : confirmSale ? <div className="flex gap-2 pt-2"><Button variant="destructive" disabled={busy} onClick={() => void run(() => sell({ data: { aircraft } }), () => `${registration} sold to broker`, 'all').then((r) => { if (r) onSold(); })}>Confirm sale</Button><Button variant="outline" onClick={() => setConfirmSale(false)}>Keep aircraft</Button></div>
        : <Button variant="outline" disabled={busy} className="mt-2 w-full border-amber/60 text-amber" onClick={() => setConfirmSale(true)}>Sell to broker</Button>}
    </div>}
  </div>;
}
