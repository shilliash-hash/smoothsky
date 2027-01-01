import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Plane } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";
import { useAirportDirectorySearch } from "@/lib/airport-directory";
import { blockerText, freelancerQuery, progressPct, type ActiveFreelancer } from "@/lib/freelancer";
import { convertToAirline, restartFreelancer } from "@/lib/freelancer.functions";
import { formatCr, isValidCompanyCode, normalizeCompanyCode } from "@/lib/rules";

function Goal({ label, value, pct }: { label: string; value: string; pct: number }) {
  return <div className="text-xs text-muted-foreground">
    <div className="flex justify-between gap-3"><span>{label}</span><b className="readout font-medium text-foreground">{value}</b></div>
    <div role="progressbar" aria-label={label} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} className="mt-1 h-1.5 overflow-hidden rounded bg-muted"><div className="h-full rounded bg-primary" style={{ width: `${pct}%` }} /></div>
  </div>;
}

/** CR-97: goal, conversion and fresh start. One cached read, no polling. */
export function FreelancerCard() {
  const qc = useQueryClient();
  const { data: s } = useQuery(freelancerQuery);
  const restart = useServerFn(restartFreelancer);
  const [converting, setConverting] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!s?.active) return null;
  const returnFrom = s.return_at ? `${s.return_at.slice(0, 16).replace("T", " ")} UTC` : null;

  async function freshStart() {
    if (busy) return;
    setBusy(true);
    try { await restart(); setRestarting(false); await qc.invalidateQueries(); toast.success("Fresh start: your freelancer capital is restored"); }
    catch (e) { toast.error(e instanceof Error ? e.message : "Fresh start failed"); }
    finally { setBusy(false); }
  }

  return <section aria-label="Freelancer career" className="instrument mt-6 p-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="readout flex items-center gap-2 text-xs uppercase text-amber"><Plane className="h-4 w-4" />Freelancer career</p>
      <Link to="/guide" search={{ ch: "freelancer" }} className="text-xs text-primary hover:underline">How it works</Link>
    </div>
    <div className="mt-3 grid gap-5 lg:grid-cols-[2fr_1fr]">
      <div>
        <h2 className="text-lg font-semibold">{s.ready ? "You are ready to start your airline" : "Your way to an airline"}</h2>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          <Goal label="Net earnings on your own ACARS flights" value={`${formatCr(s.earned)} / ${formatCr(s.need_earned)}`} pct={progressPct(s.earned, s.need_earned)} />
          <Goal label="Own ACARS flights" value={`${s.flights} / ${s.need_flights}`} pct={progressPct(s.flights, s.need_flights)} />
        </div>
        <p className="mt-3 text-sm text-muted-foreground">{s.ready
          ? <>Your airline would start with <strong className="text-foreground">{formatCr(s.full.company)}</strong> and {formatCr(s.full.wallet)} would go to your pilot wallet.</>
          : <>At the goal your airline starts with {formatCr(s.airline_capital)} plus half of your cash. The other half goes to your pilot wallet.</>}</p>
        {s.returner && <p className="mt-2 text-sm text-muted-foreground">{Number(s.frozen) > 0 && <>Your frozen <strong className="text-foreground">{formatCr(Number(s.frozen))}</strong> from the closed airline comes back with the new one. </>}{returnFrom ? <>The earliest date is {returnFrom}.</> : null}</p>}
        {s.blocker && <p role="status" className="mt-2 text-xs text-amber">{blockerText[s.blocker]}</p>}
      </div>
      <div className="flex flex-col items-stretch gap-2 lg:justify-center">
        {(!s.returner || s.ready) && <Button disabled={s.blocker !== null || returnFrom !== null} variant={s.ready ? "default" : "outline"} onClick={() => setConverting(true)}>{s.ready ? "Start your airline" : "Start an airline early"}</Button>}
        <Button asChild variant="outline"><Link to="/profile">Freeze account · private aircraft</Link></Button>
        {s.restart.available && <Button variant="outline" onClick={() => setRestarting(true)}>Fresh start</Button>}
        {!s.restart.available && s.restart.next_at && s.cash < s.restart.max_cash && <p className="text-xs text-muted-foreground">Next fresh start from {s.restart.next_at.slice(0, 10)}.</p>}
      </div>
    </div>
    {converting && <ConvertDialog s={s} onClose={() => setConverting(false)} />}
    <Dialog open={restarting} onOpenChange={open => { if (!busy) setRestarting(open); }}><DialogContent>
      <DialogTitle>Fresh start</DialogTitle>
      <DialogDescription>Your cash is set to {formatCr(s.start_capital)} and your progress towards the airline goes back to zero. Your wallet, private aircraft, logbook and ratings stay. You can do this once in 30 days.</DialogDescription>
      <div className="flex justify-end gap-2"><Button variant="outline" disabled={busy} onClick={() => setRestarting(false)}>Cancel</Button><Button disabled={busy} onClick={() => void freshStart()}>Start again</Button></div>
    </DialogContent></Dialog>
  </section>;
}

function ConvertDialog({ s, onClose }: { s: ActiveFreelancer; onClose: () => void }) {
  const qc = useQueryClient();
  const convert = useServerFn(convertToAirline);
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [available, setAvailable] = useState<boolean | null>(null);
  const [home, setHome] = useState(s.home_icao);
  const [search, setSearch] = useState("");
  const { data: airports = [] } = useAirportDirectorySearch(search);
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const terms = s.ready ? s.full : s.early;

  useEffect(() => {
    setAvailable(null);
    if (!isValidCompanyCode(code)) return;
    let live = true;
    const t = setTimeout(async () => {
      const { data } = await supabase.rpc("is_company_code_available", { p_code: normalizeCompanyCode(code) });
      if (live) setAvailable(!!data);
    }, 300);
    return () => { live = false; clearTimeout(t); };
  }, [code]);

  async function submit() {
    if (busy) return;
    setBusy(true);
    try {
      const r = await convert({ data: { name: name.trim(), code: normalizeCompanyCode(code), home, early: !s.ready } });
      await qc.invalidateQueries();
      toast.success(`Welcome, airline owner! Company cash: ${formatCr(r.company)}`);
      onClose();
    } catch (e) { toast.error(e instanceof Error ? e.message : "Conversion failed"); }
    finally { setBusy(false); }
  }

  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}><DialogContent className="max-h-[90vh] overflow-y-auto">
    <DialogTitle>{s.ready ? "Start your airline" : "Start an airline early"}</DialogTitle>
    <DialogDescription>{s.returner ? "This" : "This happens once and"} cannot be undone. Your work aircraft, logbook, ratings and private aircraft stay with you.{Number(s.frozen) > 0 ? ` The airline cash includes your frozen ${formatCr(Number(s.frozen))}.` : ""}</DialogDescription>
    <dl className="readout space-y-2 border-y border-border py-3 text-sm">
      <div className="flex justify-between gap-4"><dt className="text-muted-foreground">Your cash now</dt><dd>{formatCr(s.cash)}</dd></div>
      <div className="flex justify-between gap-4"><dt className="text-muted-foreground">Airline cash after</dt><dd className="text-primary">{formatCr(terms.company)}</dd></div>
      <div className="flex justify-between gap-4"><dt className="text-muted-foreground">Moved to your pilot wallet</dt><dd>{formatCr(terms.wallet)}</dd></div>
    </dl>
    {!s.ready && <p role="note" className="border-l-2 border-amber bg-amber/10 p-3 text-sm text-amber">You have not reached the goal yet. If you wait, the airline also keeps half of your cash on top of the {formatCr(s.airline_capital)}.</p>}
    <div className="space-y-2"><Label htmlFor="fl-name">Airline name</Label><Input id="fl-name" maxLength={60} value={name} onChange={e => setName(e.target.value)} /></div>
    <div className="space-y-2"><Label htmlFor="fl-code">Company ICAO code (3 or 4 letters)</Label>
      <div className="flex items-center gap-3"><Input id="fl-code" maxLength={4} className="readout w-28 uppercase" value={code} onChange={e => setCode(e.target.value.replace(/[^a-zA-Z]/g, "").toUpperCase())} />
        {available !== null && <span className={`text-sm ${available ? "text-success" : "text-destructive"}`}>{available ? "Available" : "Not available"}</span>}</div></div>
    <div className="space-y-2"><Label htmlFor="fl-home">Home base: <span className="readout text-primary">{home}</span></Label>
      <Input id="fl-home" placeholder="Search to change (ICAO, city)" value={search} onChange={e => setSearch(e.target.value)} />
      {search.trim().length >= 2 && <ul className="max-h-36 overflow-y-auto">{airports.map(a => <li key={a.icao}><button type="button" className="w-full px-2 py-1 text-left text-sm hover:bg-accent" onClick={() => { setHome(a.icao); setSearch(""); }}><span className="readout text-primary">{a.icao}</span> {a.name}, {a.city}</button></li>)}</ul>}</div>
    <p className="text-xs text-muted-foreground">Contracts, freelance access and applications with other airlines end, because owners do not fly for other airlines.</p>
    <label className="flex items-center gap-2 text-sm"><Checkbox checked={agreed} disabled={busy} onCheckedChange={v => setAgreed(v === true)} />I understand that this cannot be undone</label>
    <div className="flex justify-end gap-2"><Button variant="outline" disabled={busy} onClick={onClose}>Cancel</Button><Button disabled={busy || !agreed || !available || name.trim().length < 3} onClick={() => void submit()}>{busy ? "Processing…" : "Start airline"}</Button></div>
  </DialogContent></Dialog>;
}
