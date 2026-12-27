import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { AirlineExitQuote, AirlineExitResult } from "@/lib/freelancer";
import { closeAirline, getAirlineExitQuote } from "@/lib/freelancer.functions";
import { formatCr } from "@/lib/rules";

const OWNERSHIP = { OWNED: "sold to the broker", LEASED: "lease ended", RENTAL: "rental returned" } as const;

/** CR-115: an airline owner goes back to a freelancer career. Nothing is read until the window is opened. */
export function CloseAirline() {
  const [open, setOpen] = useState(false);
  return <section aria-label="Close the airline" className="instrument mt-6 p-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <p className="text-xs uppercase text-muted-foreground">Back to freelancing</p>
        <p className="mt-1 text-sm text-muted-foreground">Close your airline and fly as a freelancer, or for other airlines. <Link to="/guide" search={{ ch: "freelancer" }} className="text-primary hover:underline">How it works</Link></p>
      </div>
      <Button variant="outline" onClick={() => setOpen(true)}>Close the airline…</Button>
    </div>
    {open && <CloseDialog onClose={() => setOpen(false)} />}
  </section>;
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return <div className="flex justify-between gap-4"><dt className="text-muted-foreground">{label}</dt><dd className={strong ? "text-primary" : undefined}>{value}</dd></div>;
}

function Amounts({ q, r }: { q: AirlineExitQuote; r: AirlineExitResult }) {
  return <>
    {r.aircraft.length > 0 && <ul className="readout space-y-1 text-xs text-muted-foreground">{r.aircraft.map(a =>
      <li key={a.registration} className="flex justify-between gap-4"><span>{a.registration} · {OWNERSHIP[a.ownership]}</span><span>{formatCr(a.amount)}</span></li>)}</ul>}
    <dl className="readout space-y-2 border-y border-border py-3 text-sm">
      <Row label="Company cash now" value={formatCr(r.cash_before)} />
      <Row label="Cash after returning the fleet and bases" value={formatCr(r.cash_after_sale)} />
      {r.stakes_paid > 0 && <Row label="Paid out to your stakeholders" value={formatCr(r.stakes_paid)} />}
      {r.capital_returned > 0 && <Row label="Starting capital returned" value={formatCr(r.capital_returned)} />}
      <Row label="To your pilot wallet now" value={formatCr(r.wallet)} strong />
      <Row label="Frozen until your next airline" value={formatCr(r.frozen)} />
      {r.debt_written_off > 0 && <Row label="Debt written off" value={formatCr(r.debt_written_off)} />}
      <Row label="Your freelancer cash" value={formatCr(r.freelancer_cash)} strong />
    </dl>
    {r.private_funding > 0 && <p className="text-xs text-muted-foreground">The {formatCr(r.private_funding)} the company paid for your private aircraft is taken off the amount paid to your wallet now and added to the frozen part.</p>}
    {!r.wallet_eligible && r.profit > 0 && <p role="note" className="text-xs text-amber">Your account is too new or has too few ACARS flights for a payout now, so the whole profit is frozen.</p>}
    {r.private_forfeited && <p role="note" className="border-l-2 border-destructive bg-destructive/10 p-3 text-sm text-destructive">Your airline is in debt: the private aircraft and everything on your pilot wallet are lost.</p>}
    <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">
      <li>{r.pilots_released > 0 ? `${r.pilots_released} pilot contract(s) end. ` : ""}{r.fbos_closed > 0 ? `${r.fbos_closed} FBO base(s) close. ` : ""}Warehouses, scheduled routes, applications and alliance membership end.</li>
      <li>Your logbook, ratings{r.private_forfeited ? "" : ", pilot wallet and private aircraft"} stay.</li>
      <li>You can start an airline again after {q.return_days} days, once you reach the freelancer goal. Then you can close it again after {q.repeat_days} days.</li>
      <li>You cannot buy airline stakes for {q.stake_lock_days} days.</li>
    </ul>
  </>;
}

function CloseDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const load = useServerFn(getAirlineExitQuote);
  const close = useServerFn(closeAirline);
  const { data: q, error, isLoading } = useQuery({
    queryKey: ["airline-exit-quote"], queryFn: () => load(), staleTime: Infinity, gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false, retry: false,
  });
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (busy) return;
    setBusy(true);
    try {
      await close({ data: { confirm } });
      onClose();
      await qc.invalidateQueries();
      toast.success("Your airline is closed. You are now a freelancer.");
    } catch (e) { toast.error(e instanceof Error ? e.message : "Closing failed"); }
    finally { setBusy(false); }
  }

  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}><DialogContent className="max-h-[90vh] overflow-y-auto">
    <DialogTitle>Close {q?.name ?? "the airline"}</DialogTitle>
    <DialogDescription>This cannot be undone. Check what happens before you confirm.</DialogDescription>
    {isLoading && <p role="status" className="text-sm text-muted-foreground">Calculating…</p>}
    {error && <p role="alert" className="text-sm text-destructive">{error.message}</p>}
    {q && q.blockers.length > 0 && <div><p className="text-sm">Before you can close the airline:</p>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-amber">{q.blockers.map(b => <li key={b.text}>{b.text}</li>)}</ul></div>}
    {q?.quote && <>
      <Amounts q={q} r={q.quote} />
      <div className="space-y-2"><Label htmlFor="exit-code">Type <span className="readout text-primary">{q.icao}</span> to confirm</Label>
        <Input id="exit-code" maxLength={3} className="readout w-28 uppercase" value={confirm} onChange={e => setConfirm(e.target.value.toUpperCase())} /></div>
    </>}
    <div className="flex justify-end gap-2"><Button variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
      {q?.quote && <Button variant="destructive" disabled={busy || confirm !== q.icao} onClick={() => void submit()}>{busy ? "Closing…" : "Close the airline"}</Button>}</div>
  </DialogContent></Dialog>;
}
