import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { airportDevAdminKey } from "@/lib/airport-development";
import { barRecountText, fetchAirportSize, recountAirportBar, saveAirportSize, type AirportSizeInfo, type BarRecount } from "@/lib/admin-airport-size";

/**
 * CR-69: Admin → Airport T-tool. Type an ICAO, see the current T and pools, pick the new T, give a reason, save.
 * Mounted only while the tab is open. Nothing is read until "Load"; no polling, no cache.
 * The server recomputes the CR-65 bar target from the new pools and RECOUNTS the bar from its counted flights (CR-79, level stays),
 * and locks the size against re-imports. "Preview bar recount" writes nothing; "Recount bar" applies the same recount.
 */
const SIZES = [1, 2, 3, 4, 5, 6, 7] as const;
const kg = (v: number) => (v >= 1000 ? `${Math.round(v / 100) / 10} t` : `${v} kg`);

export function AdminAirportSize() {
  const qc = useQueryClient();
  const [icao, setIcao] = useState("");
  const [info, setInfo] = useState<AirportSizeInfo | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [bar, setBar] = useState<BarRecount | null>(null);
  const [preview, setPreview] = useState<BarRecount | null>(null);

  async function load() {
    const code = icao.trim().toUpperCase();
    if (busy || code.length < 3) return;
    setBusy(true);
    try {
      const r = await fetchAirportSize(code);
      setInfo(r); setNext(r.size); setReason(""); setBar(null); setPreview(null);
    } catch (e) { setInfo(null); toast.error(e instanceof Error ? e.message : "Read failed"); } finally { setBusy(false); }
  }

  const changed = !!info && next != null && next !== info.size;
  const canSave = !busy && changed && reason.trim().length >= 3;
  async function save() {
    if (!info || next == null || !canSave) return;
    setBusy(true);
    try {
      const res = await saveAirportSize(info.icao, next, reason.trim());
      toast.success(`${info.icao}: T${info.size} → T${next}`);
      setBar(res.bar ?? null); setPreview(null);
      await qc.invalidateQueries({ queryKey: airportDevAdminKey });
      await qc.invalidateQueries({ queryKey: ["airport-dev"] });
      const r = await fetchAirportSize(info.icao);
      setInfo(r); setNext(r.size); setReason("");
    } catch (e) { toast.error(e instanceof Error ? e.message : "Save failed"); } finally { setBusy(false); }
  }

  async function recount(apply: boolean) {
    if (!info || busy) return;
    setBusy(true);
    try {
      const r = await recountAirportBar(info.icao, apply);
      if (apply) {
        setBar(r); setPreview(null);
        toast.success(`${info.icao}: ${barRecountText(r)}`);
        await qc.invalidateQueries({ queryKey: airportDevAdminKey });
        await qc.invalidateQueries({ queryKey: ["airport-dev"] });
      } else setPreview(r);
    } catch (e) { toast.error(e instanceof Error ? e.message : "Recount failed"); } finally { setBusy(false); }
  }

  return <section>
    <h2 className="border-b border-border pb-3 text-xl font-semibold">Airport T-tool</h2>
    <p className="mt-2 text-sm text-muted-foreground">Fix an airport's T level (1–7). Passenger, cargo and freighter pools follow the new T immediately; the development bar of that airport is recounted from the flights already counted at its current level, measured against the new pools (the level never drops). Settled flights, quotes and accepted missions are not changed. The airport is then protected from automatic re-imports.</p>
    <form className="mt-4 flex flex-wrap items-end gap-2" onSubmit={e => { e.preventDefault(); void load(); }}>
      <label className="text-sm">ICAO<Input aria-label="ICAO" className="readout mt-1 w-32 uppercase" maxLength={4} value={icao} onChange={e => setIcao(e.target.value)} placeholder="KLGA" /></label>
      <Button type="submit" variant="outline" disabled={busy || icao.trim().length < 3}>{busy && !info && <Loader2 className="animate-spin" />}Load</Button>
    </form>
    {info && <div className="mt-5 border-y border-border py-4">
      <p className="text-sm"><span className="readout text-primary">{info.icao}</span> <span className="font-semibold">{info.name}</span> <span className="text-muted-foreground">· {info.country} · {info.airport_type}{info.longest_runway_ft ? ` · ${info.longest_runway_ft} ft` : ""}</span></p>
      <p className="readout mt-1 text-xs text-muted-foreground">Now T{info.size}{info.size_locked ? " (set manually)" : ""} · pax pool {info.pax_pool} · belly cargo {kg(info.cargo_pool)} · freighters {kg(info.freighter_pool)}</p>
      {info.last_change && <p className="mt-1 text-xs text-muted-foreground">Last change: T{info.last_change.from} → T{info.last_change.to} on {info.last_change.at.slice(0, 10)} — {info.last_change.reason}</p>}
      <div className="mt-4 flex flex-wrap gap-2" role="radiogroup" aria-label="New T level">
        {SIZES.map(s => <Button key={s} type="button" size="sm" role="radio" aria-checked={next === s} variant={next === s ? "default" : "outline"} onClick={() => setNext(s)}>T{s}</Button>)}
      </div>
      <label className="mt-4 block text-sm">Reason (logged)<Input aria-label="Reason" className="mt-2" value={reason} maxLength={300} onChange={e => setReason(e.target.value)} placeholder="e.g. player report: ~30 M passengers a year" /></label>
      <div className="mt-4 flex justify-end"><Button disabled={!canSave} onClick={() => void save()}>{busy && <Loader2 className="animate-spin" />}{changed ? `Save T${info.size} → T${next}` : "Save"}</Button></div>
      <div className="mt-5 border-t border-border pt-4">
        <p className="text-sm font-semibold">Development bar</p>
        <p className="mt-1 text-xs text-muted-foreground">Recount the current level from its counted flights against the current T. Preview writes nothing.</p>
        {bar && <p className="readout mt-2 text-xs">Saved: {barRecountText(bar)}</p>}
        {preview && <p className="readout mt-2 text-xs">Preview: {barRecountText(preview)}</p>}
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={() => void recount(false)}>Preview bar recount</Button>
          <Button type="button" disabled={busy || !preview || !!preview.skipped || preview.from_pct === preview.to_pct} onClick={() => void recount(true)}>Recount bar</Button>
        </div>
      </div>
    </div>}
  </section>;
}
