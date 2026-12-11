import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { upgradeFobModule } from "@/lib/fleet.functions";
import { fboGuestSummaryQuery } from "@/lib/fleet";
import { displayTerminology } from "@/lib/display-terminology";
import { formatCr } from "@/lib/rules";

/**
 * CR-54: Maintenance Bay L1 (own fleet only) → L2 (public: other companies may service A/C/D checks here, the owner earns a share).
 * No query on the list: the level arrives with the bases the page already loads; revenue is fetched only when "Guest MRO" is opened
 * (staleTime 5 min, no polling).
 */
export function MaintenanceBayL2({ base, level, cost, sharePct, balance, blocked }: { base: string; level: number; cost: number; sharePct: number; balance: number; blocked: boolean }) {
  const qc = useQueryClient();
  const upgrade = useServerFn(upgradeFobModule);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const summary = useQuery(fboGuestSummaryQuery(base, open && level >= 2));
  async function run() {
    setBusy(true);
    try { await upgrade({ data: { base } }); toast.success(`Maintenance Bay is now public (L2) · ${formatCr(cost)}`); setConfirm(false); await qc.invalidateQueries(); }
    catch (e) { toast.error(displayTerminology(e instanceof Error ? e.message : "Upgrade failed")); }
    finally { setBusy(false); }
  }
  if (level >= 2) return <div className="mt-2 text-xs">
    <p className="readout text-primary">L2 · Public bay: other companies can service checks here · you earn {Math.round(sharePct * 100)}% of each guest check</p>
    <button type="button" className="mt-1 inline-flex items-center gap-1 text-muted-foreground underline-offset-2 hover:underline" aria-expanded={open} onClick={() => setOpen(o => !o)}><Users className="h-3 w-3" aria-hidden />Guest MRO revenue</button>
    {open && (summary.isPending ? <p className="mt-1 text-muted-foreground">Loading…</p> : summary.error ? <p className="mt-1 text-destructive">{summary.error.message}</p> : summary.data && <p className="readout mt-1 text-muted-foreground">
      7 days: {summary.data.d7.checks} checks · {formatCr(summary.data.d7.commission)} · 30 days: {summary.data.d30.checks} checks · {formatCr(summary.data.d30.commission)} · weekly cap {formatCr(summary.data.weekly_cap)}{summary.data.public ? "" : " · not public right now (vacation or closing)"}
    </p>)}
  </div>;
  return <div className="mt-2 text-xs">
    <p className="readout text-muted-foreground">L1 · Own fleet only. L2 opens the bay to other companies (catalogue price, +1 airport level for them) and pays you {Math.round(sharePct * 100)}% of every check that was due.</p>
    {confirm
      ? <div className="mt-2 flex gap-2"><Button size="sm" disabled={busy || blocked || balance < cost} onClick={() => void run()}>Confirm {formatCr(cost)}</Button><Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirm(false)}>Cancel</Button></div>
      : <Button size="sm" variant="outline" className="mt-2" disabled={busy || blocked || balance < cost} onClick={() => setConfirm(true)}>Upgrade to L2 · Public bay · {formatCr(cost)}</Button>}
  </div>;
}
