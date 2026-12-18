// CR-81b: wymiana załóg w sojuszu. Dane dopiero po otwarciu panelu (jedno RPC, staleTime 10 min), akcje przez RPC, bez pollingu.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Plane } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  allianceCrewKey, allianceCrewQuery, crewActive, crewDispatch, crewFlightAction, crewQuote, setAllianceCrew, validateCommission,
  type CrewAircraft, type CrewQuote,
} from "@/lib/alliances";

const errMsg = (e: unknown) => (e && typeof e === "object" && "message" in e ? String((e as { message: unknown }).message) : "Something went wrong");

export function AllianceCrew() {
  const [open, setOpen] = useState(false);
  const q = useQuery(allianceCrewQuery(open));
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [pct, setPct] = useState<string | null>(null);
  const [pick, setPick] = useState<CrewAircraft | null>(null);
  const [dest, setDest] = useState(""); const [fno, setFno] = useState(""); const [quote, setQuote] = useState<CrewQuote | null>(null);
  const d = q.data && q.data.member ? q.data : null;

  async function run(fn: () => Promise<unknown>, ok: string, reset = false) {
    if (busy) return; setBusy(true);
    try { await fn(); toast.success(ok); if (reset) { setPick(null); setQuote(null); setDest(""); setFno(""); } await qc.invalidateQueries({ queryKey: allianceCrewKey }); }
    catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); }
  }
  if (!open) return <div className="max-w-xl border border-border bg-panel p-3">
    <h3 className="readout mb-1 text-xs uppercase text-amber">Crew exchange</h3>
    <p className="mb-2 text-xs text-muted-foreground">Fly a partner airline's aircraft for a commission, or let partners fly yours.</p>
    <Button size="sm" variant="outline" onClick={() => setOpen(true)}>Open</Button>
  </div>;
  if (q.isLoading || !d) return <p className="py-4 text-center text-muted-foreground">Loading…</p>;
  const shown = pct ?? String(d.my_commission_pct);
  const parsed = validateCommission(shown, d.max_commission_pct);
  return <div className="space-y-4">
    <div className="max-w-xl border border-border bg-panel p-3">
      <h3 className="readout mb-2 text-xs uppercase text-amber">Your airline as a host</h3>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant={d.my_crew_enabled ? "default" : "outline"} disabled={busy || parsed == null}
          onClick={() => parsed != null && run(() => setAllianceCrew(!d.my_crew_enabled, parsed), d.my_crew_enabled ? "Partners can no longer fly your aircraft" : "Partners can fly your aircraft")}>
          {d.my_crew_enabled ? "Open to partners" : "Closed"}
        </Button>
        <label className="text-xs text-muted-foreground" htmlFor="crew-pct">Commission %</label>
        <Input id="crew-pct" className="w-20" inputMode="decimal" value={shown} onChange={e => setPct(e.target.value)} aria-invalid={parsed == null} />
        <Button size="sm" variant="outline" disabled={busy || parsed == null} onClick={() => parsed != null && run(() => setAllianceCrew(d.my_crew_enabled, parsed), "Saved")}>Save</Button>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">Max {d.max_commission_pct}% of the flight net, frozen when the flight is dispatched. The partner's pay is capped by weekly anti-abuse limits; any excess stays with your airline. While a partner flies your aircraft, you cannot dispatch it yourself.</p>
    </div>

    <div className="border border-border bg-panel p-3">
      <h3 className="readout mb-2 text-xs uppercase text-amber">Partner aircraft</h3>
      {d.aircraft.length === 0 ? <p className="text-sm text-muted-foreground">No partner has opened an available aircraft.</p> :
        <ul className="divide-y divide-border">{d.aircraft.map(a => <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
          <span><span className="readout text-primary">{a.registration}</span> · {a.model} · {a.location_icao} <span className="text-muted-foreground">— {a.company_name} [{a.company_icao}] · {a.commission_pct}%</span></span>
          {a.blocker ? <span className="text-xs text-muted-foreground">{a.blocker}</span> : !a.rated ? <span className="text-xs text-muted-foreground">Type rating T{a.tier} required</span> :
            <Button size="sm" variant="outline" onClick={() => { setPick(a); setQuote(null); }}><Plane className="mr-1 h-3 w-3" />Plan</Button>}
        </li>)}</ul>}
      {pick && <div className="mt-3 space-y-2 border-t border-border pt-3">
        <p className="text-sm">Flight with <span className="readout text-primary">{pick.registration}</span> from {pick.location_icao}</p>
        <div className="flex flex-wrap gap-2">
          <Input aria-label="Destination ICAO" placeholder="Destination ICAO" maxLength={4} className="readout w-32 uppercase" value={dest} onChange={e => { setDest(e.target.value.toUpperCase()); setQuote(null); }} />
          <Input aria-label="Flight number" placeholder="Flight number" maxLength={8} className="w-32" value={fno} onChange={e => setFno(e.target.value.toUpperCase())} />
          <Button size="sm" variant="outline" disabled={busy || dest.length < 3} onClick={() => run(async () => setQuote(await crewQuote(pick.id, dest)), "Quote ready")}>Quote</Button>
          <Button size="sm" disabled={busy || !quote} onClick={() => run(() => crewDispatch(pick.id, dest, fno), "Flight dispatched", true)}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Dispatch"}</Button>
          <Button size="sm" variant="ghost" onClick={() => { setPick(null); setQuote(null); }}>Close</Button>
        </div>
        {quote && <p className="text-xs text-muted-foreground">Your commission on this flight: <span className="readout text-primary">{Number(quote.pilot_share).toLocaleString("en-US")} SC</span> ({quote.commission_pct}% of net, frozen at dispatch, subject to weekly limits). The airline owner carries the operating costs.</p>}
      </div>}
    </div>

    <div className="border border-border bg-panel p-3">
      <h3 className="readout mb-2 text-xs uppercase text-amber">My alliance flights</h3>
      {d.flights.length === 0 ? <p className="text-sm text-muted-foreground">No alliance flights yet.</p> :
        <ul className="divide-y divide-border">{d.flights.map(f => <li key={f.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
          <span><span className="readout">{f.flight_number || "—"}</span> {f.origin_icao} → {f.destination_icao} <span className="text-muted-foreground">· {f.status} · {f.commission_pct ?? 0}%</span></span>
          {crewActive(f.status) && <span className="flex gap-2">
            <Button size="sm" variant="outline" disabled={busy} onClick={() => run(() => crewFlightAction("cancel", f.id), "Flight cancelled")}>Cancel</Button></span>}
        </li>)}</ul>}
      <p className="mt-2 text-xs text-muted-foreground">Fly the flight with the ACARS client as usual. A partner's flight keeps its frozen terms even if someone leaves the alliance.</p>
    </div>
  </div>;
}
