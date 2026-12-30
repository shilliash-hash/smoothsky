import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { PilotOps } from "@/lib/pilot.functions";
import { purchasePlan, type PrivateAircraft, type PrivateHangarStatus } from "@/lib/private-hangar";
import { buyPrivateAircraft, sellPrivateAircraft } from "@/lib/private-hangar.functions";
import { formatCr } from "@/lib/rules";

const Row = ({ label, value }: { label: string; value: string }) => <div className="flex justify-between gap-4"><dt className="text-muted-foreground">{label}</dt><dd>{value}</dd></div>;

/** CR-99: the owned private aircraft with the broker's offer. Used by airline owners, freelancers and pilots. */
export function PrivateAircraftCard({ aircraft: a, wallet }: { aircraft: PrivateAircraft; wallet: number }) {
  const qc = useQueryClient();
  const sell = useServerFn(sellPrivateAircraft);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  async function confirmSale() {
    if (busy) return;
    setBusy(true);
    try { const r = await sell({ data: { aircraft: a.id } }); setOpen(false); await qc.invalidateQueries(); toast.success(`${a.registration} sold · ${formatCr(r.payout)} on your private account`); }
    catch (e) { toast.error(e instanceof Error ? e.message : "Sale failed"); }
    finally { setBusy(false); }
  }
  return <div className="mt-3 text-sm">
    <p><span className="readout text-primary">{a.registration}</span> · {a.model} · T{a.tier} · at <span className="readout">{a.location_icao}</span></p>
    {a.company_pays
      ? <p className="mt-1 text-muted-foreground">Fly it from <Link to="/dispatch" className="text-primary underline">Dispatch</Link>, also on missions. Your company pays the costs and earns the revenue. Only you can fly it.</p>
      : <p className="mt-1 text-muted-foreground">Fly it from <Link to="/crew" className="text-primary underline">Crew ops</Link>. Your private account pays the costs and receives the profit.</p>}
    <Button className="mt-3" size="sm" variant="outline" disabled={a.blocked !== null} onClick={() => setOpen(true)}>Sell to the broker</Button>
    {a.blocked && <p className="mt-2 text-xs text-muted-foreground">{a.blocked}</p>}
    <Dialog open={open} onOpenChange={v => { if (!busy) setOpen(v); }}><DialogContent>
      <DialogTitle>Sell {a.registration} to the broker?</DialogTitle>
      <DialogDescription>The broker pays less than the price of a new aircraft. The sale is final.</DialogDescription>
      <dl className="readout space-y-2 border-y border-border py-3 text-sm">
        {Number(a.overdue_deduction) > 0 && <Row label="Deduction for an overdue check" value={`−${formatCr(Number(a.overdue_deduction))}`} />}
        <Row label="Broker's offer" value={formatCr(Number(a.payout))} />
        <Row label="Private account now" value={formatCr(wallet)} />
        <Row label="Private account after the sale" value={formatCr(wallet + Number(a.payout))} />
      </dl>
      <div className="flex justify-end gap-2"><Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>Keep it</Button><Button disabled={busy} onClick={() => void confirmSale()}>{busy ? "Processing…" : "Sell aircraft"}</Button></div>
    </DialogContent></Dialog>
  </div>;
}

/** CR-99: airline owner's panel: purchase (first aircraft may be paid by the company) or the owned aircraft. */
export function OwnerPrivateHangar({ hangar: h, ops }: { hangar: PrivateHangarStatus; ops: PilotOps | undefined }) {
  const qc = useQueryClient();
  const buy = useServerFn(buyPrivateAircraft);
  const [type, setType] = useState("");
  const [registration, setRegistration] = useState("");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const chosen = ops?.personal_types.find(t => t.id === type);
  const price = Number(chosen?.purchase_price ?? 0);
  const plan = chosen ? purchasePlan(price, h) : null;
  async function confirmPurchase() {
    if (busy || !chosen || !plan || plan.block) return;
    setBusy(true);
    try { await buy({ data: { type: chosen.id, ...(registration ? { registration } : {}), companyFunds: plan.fromCompany > 0 } }); setOpen(false); setType(""); setRegistration(""); await qc.invalidateQueries(); toast.success("Private aircraft purchased. It is ready in Dispatch."); }
    catch (e) { toast.error(e instanceof Error ? e.message : "Purchase failed"); }
    finally { setBusy(false); }
  }
  return <>
    <p className="mt-3 text-sm">Private account: <span className="readout text-primary">{formatCr(h.wallet)}</span></p>
    {h.aircraft ? <PrivateAircraftCard aircraft={h.aircraft} wallet={h.wallet} /> : <>
      <p className="mt-2 text-sm text-muted-foreground">Own one Tier 1–3 aircraft that only you can fly. Your company pays for its flights and earns the revenue, missions included. It does not count toward your lease limit. {h.company_can_fund ? "Your company can pay for the first one." : "Your next one is paid from the private account only."}</p>
      <select aria-label="Private aircraft type" className="mt-3 w-full rounded-sm border border-border bg-background px-2 py-2 text-sm" value={type} onChange={e => setType(e.target.value)}>
        <option value="">Choose aircraft…</option>
        {ops?.personal_types.map(t => <option key={t.id} value={t.id}>{t.model} · T{t.tier} · {t.pax} pax · {formatCr(Number(t.purchase_price))}</option>)}
      </select>
      <Input aria-label="Private aircraft registration" className="mt-2" placeholder="Registration (optional, assigned if empty)" value={registration} onChange={e => setRegistration(e.target.value.toUpperCase())} />
      <Button className="mt-3 w-full" disabled={!plan || plan.block !== null} onClick={() => setOpen(true)}>{plan?.block ?? (chosen ? `Buy for ${formatCr(price)}` : "Buy aircraft")}</Button>
    </>}
    <p className="mt-3 border-l-2 border-amber bg-amber/10 p-2 text-xs text-amber">When you sell the aircraft, the money goes to your private account. It can pay only for your next private aircraft and never returns to the company. If you restructure the company, you lose the private aircraft and the whole account.</p>
    {chosen && plan && <Dialog open={open} onOpenChange={v => { if (!busy) setOpen(v); }}><DialogContent>
      <DialogTitle>Buy a private {chosen.model}?</DialogTitle>
      <DialogDescription>{plan.fromCompany > 0 ? "Your company pays for this first aircraft. The money cannot return to the company, even if you sell the aircraft." : "Paid from your private account."}</DialogDescription>
      <dl className="readout space-y-2 border-y border-border py-3 text-sm">
        <Row label="Price" value={formatCr(price)} />
        <Row label="From the private account" value={formatCr(plan.fromWallet)} />
        <Row label="From company cash" value={formatCr(plan.fromCompany)} />
        {plan.fromCompany > 0 && <Row label="Company cash after" value={formatCr(Number(h.company_cash ?? 0) - plan.fromCompany)} />}
      </dl>
      <div className="flex justify-end gap-2"><Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>Cancel</Button><Button disabled={busy} onClick={() => void confirmPurchase()}>{busy ? "Processing…" : "Buy aircraft"}</Button></div>
    </DialogContent></Dialog>}
  </>;
}
