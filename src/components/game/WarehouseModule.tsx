import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Check, Plus, Warehouse } from "lucide-react";
import { Button } from "@/components/ui/button";
import { displayTerminology } from "@/lib/display-terminology";
import { formatCr } from "@/lib/rules";
import { WAREHOUSE_KEY, installWarehouse, kgLabel } from "@/lib/warehouse";

/**
 * CR-101b (docs/sql/0202): the Commodity warehouse as a paid FBO module on a base card (/bases). No query of its own: the flag comes
 * with the bases list and the prices with the economy settings the page already holds.
 */
export function WarehouseModule({ base, airport, installed, setup, upkeep, capacityKg, balance, blocked }: { base: string; airport: string; installed: boolean; setup: number; upkeep: number; capacityKg: number; balance: number; blocked: boolean }) {
  const qc = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true);
    try {
      const r = await installWarehouse(base);
      toast.success(`Warehouse built at ${r.airport} · ${formatCr(r.cost)} · ${kgLabel(r.capacity_kg)} of space`);
      setConfirm(false);
      await Promise.all([qc.invalidateQueries({ queryKey: ["bases"] }), qc.invalidateQueries({ queryKey: WAREHOUSE_KEY })]);
    } catch (e) { toast.error(displayTerminology(e instanceof Error ? e.message : "Investment failed")); }
    finally { setBusy(false); }
  }
  return <div className="border-t border-border pt-3">
    <div className="flex items-center justify-between gap-2">
      <span className="flex items-center gap-2 text-sm"><Warehouse className="h-4 w-4" />Commodity warehouse</span>
      {installed ? <Check aria-label="Installed" className="h-4 w-4 text-success" />
        : !confirm && <Button size="sm" variant="outline" disabled={busy || blocked || balance < setup} onClick={() => setConfirm(true)}><Plus className="h-3 w-3" />Install</Button>}
    </div>
    <p className="mt-1 text-xs text-muted-foreground">{kgLabel(capacityKg)} per airport level · {formatCr(upkeep)}/week{!installed && ` · ${formatCr(setup)} setup`}</p>
    {!installed && confirm && <div className="mt-2 text-xs">
      <p className="text-muted-foreground">Build a warehouse at {airport}? You can then order goods from local factories during a production boom. Weekly upkeep increases by {formatCr(upkeep)}. The setup payment is non-refundable.</p>
      <div className="mt-2 flex gap-2"><Button size="sm" disabled={busy || blocked || balance < setup} onClick={() => void run()}>Confirm {formatCr(setup)}</Button><Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirm(false)}>Cancel</Button></div>
    </div>}
  </div>;
}
