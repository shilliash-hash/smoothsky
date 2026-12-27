import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { performMaintenance, quoteMaintenance, type MaintenanceKind, type MaintenanceQuote } from "@/lib/fleet.functions";
import { economyQuery } from "@/lib/game";
import { maintenanceDueConfig, maintenanceStatusLabel, reliabilityAfter, reliabilityBand, type CheckKind, type MaintenanceState } from "@/lib/maintenance";
import { formatCr } from "@/lib/rules";

const kinds: { kind: MaintenanceKind; label: string; effect: string }[] = [
  { kind: "A", label: "A-Check", effect: "Resets A-Check timer (100 FH) · +10% Reliability" },
  { kind: "C", label: "C-Check", effect: "Resets A & C timers (600 FH) · Restores ≥95% Reliability" },
  { kind: "D", label: "D-Check", effect: "Full overhaul (2,400 FH) · Restores 100% Reliability" },
  { kind: "MECHANIC", label: "Fly-in Mechanic", effect: "Clears active defects & AOG only (keeps check timers)" },
];

export function MaintenancePanel({ aircraft, state, idle }: { aircraft: string; state: MaintenanceState; idle: boolean }) {
  const [open, setOpen] = useState(false);
  const [quotes, setQuotes] = useState<MaintenanceQuote[] | null>(null);
  const [busy, setBusy] = useState(false);
  const quote = useServerFn(quoteMaintenance), perform = useServerFn(performMaintenance);
  const qc = useQueryClient();
  const { data: economy } = useQuery(economyQuery); // shared cache ["economy"], 15 min
  if (state.reliability_pct == null) return null;
  const rel = Number(state.reliability_pct), status = state.maintenance_status ?? "OPERATIONAL";
  const { interval } = maintenanceDueConfig(economy);
  const flown: [CheckKind, number][] = [["A", Number(state.hours_since_a_check ?? 0)], ["C", Number(state.hours_since_c_check ?? 0)], ["D", Number(state.hours_since_d_check ?? 0)]];
  const show = async () => {
    setOpen(true); setQuotes(null);
    try { setQuotes(await Promise.all(kinds.map(k => quote({ data: { aircraft, kind: k.kind } })))); } catch (e) { toast.error(e instanceof Error ? e.message : "Quote failed"); }
  };
  const run = async (kind: MaintenanceKind, hostFob?: string) => {
    setBusy(true);
    try { await perform({ data: { aircraft, kind, ...(hostFob ? { hostFob } : {}) } }); toast.success(hostFob ? "Maintenance completed in the public bay" : "Maintenance completed"); setOpen(false); await qc.invalidateQueries(); }
    catch (e) { toast.error(e instanceof Error ? e.message : "Maintenance failed"); } finally { setBusy(false); }
  };
  return <div className="mt-3 border-t border-border pt-3">
    <div className="readout flex items-center justify-between text-xs">
      <span className="text-muted-foreground">Reliability · {reliabilityBand(rel)}</span>
      <span className={status === "OPERATIONAL" ? "text-success" : status === "MINOR_DEFECT" ? "text-amber" : "text-destructive"}>{maintenanceStatusLabel[status] ?? status}</span>
    </div>
    <div className="mt-1 h-1.5 rounded-full bg-muted"><div className={`h-full rounded-full ${rel >= 70 ? "bg-primary" : rel >= 50 ? "bg-amber" : "bg-destructive"}`} style={{ width: `${rel}%` }} /></div>
    <p className="readout mt-1 text-xs text-muted-foreground">{rel.toFixed(1)}%</p>
    <p className="readout mt-0.5 text-xs text-muted-foreground" title="Flight hours since each check / interval between checks">Flown since check: {flown.map(([k, h]) => `${k} ${h.toFixed(1)}/${interval[k]}`).join(" · ")} FH</p>
    <Button size="sm" variant="outline" className="mt-2 w-full" disabled={!idle} onClick={show}><Wrench className="h-4 w-4" />Maintenance</Button>
    <Dialog open={open} onOpenChange={o => !busy && setOpen(o)}><DialogContent>
      <DialogTitle>Maintenance & MRO</DialogTitle>
      <DialogDescription>Check availability depends on airport size. Your FBO Maintenance Bay adds +1 facility level and a discount (35% for owned aircraft, 15% for leased). A public Maintenance Bay of another company adds +1 level at the catalogue price. Checks past their interval cost +25% (overdue) or +50% (grounded).</DialogDescription>
      {!quotes ? <p className="text-sm text-muted-foreground">Loading quotes…</p> : <div className="divide-y divide-border">
        {quotes.map((q, i) => <div key={q.kind} className="py-2.5 text-sm">
          <div className="flex items-center justify-between gap-3">
            <div className="space-y-0.5">
              <p className="font-medium">{kinds[i]?.label}{q.zone && q.zone !== "OK" && <span className={`readout ml-2 rounded-sm px-1.5 py-0.5 text-[10px] ${q.zone === "GROUNDED" ? "bg-destructive/20 text-destructive" : "bg-amber/20 text-amber"}`}>{q.zone === "GROUNDED" ? "GROUNDED" : "OVERDUE"}{Number(q.surcharge_pct ?? 0) > 0 ? ` +${Math.round(Number(q.surcharge_pct) * 100)}%` : ""}</span>}</p>
              <p className="text-xs text-muted-foreground">{kinds[i]?.effect}{(q.kind !== "MECHANIC" || status !== "OPERATIONAL") && ` · now ${rel.toFixed(1)}% → ${reliabilityAfter(q.kind, rel).toFixed(1)}%`}</p>
              <p className="readout text-xs text-muted-foreground">{q.available ? (q.fbo_bay ? `FBO bay discount · was ${formatCr(q.base_cost)}` : `Available here · Airport level ${q.airport_level}`) : `Requires level ${q.required_level} (here ${q.airport_level})`}</p>
            </div>
            <Button size="sm" disabled={busy || !q.available} onClick={() => run(q.kind)}>{formatCr(q.cost)}</Button>
          </div>
          {(q.guest_bays ?? []).filter(g => g.quote.available).slice(0, 3).map(g => <div key={g.fob_id} className="mt-1.5 flex items-center justify-between gap-3 rounded border border-border px-2 py-1.5">
            <p className="readout text-xs text-muted-foreground">Public bay · {g.company} · level {g.quote.airport_level}</p>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => run(q.kind, g.fob_id)}>{formatCr(g.quote.cost)}</Button>
          </div>)}
        </div>)}
      </div>}
    </DialogContent></Dialog>
  </div>;
}
