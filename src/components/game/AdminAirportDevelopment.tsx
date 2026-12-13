import { useState } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  airportDevAdminKey, fetchAirportDevOwners, fetchAirportDevPage, freezeAirportDev, runAirportDevTick, setAirportDevLevel,
  type AdminAirportDevRow,
} from "@/lib/airport-development";

/**
 * CR-65: Admin → Airport development. Mounted only while the tab is open.
 * Keyset pages of 20 (level, progress, icao), staleTime 60 s, no polling, no refetch on focus.
 * The owner breakdown is read only when a row is expanded. Every write is an admin RPC with a reason (docs/sql/0155).
 */
type Pending =
  | { kind: "freeze"; row: AdminAirportDevRow }
  | { kind: "set"; row: AdminAirportDevRow }
  | { kind: "tick" };

const fmt = (v: string | null) => (v ? new Date(v).toISOString().slice(0, 16).replace("T", " ") + "Z" : "—");
const pct = (v: number | null | undefined) => (v == null ? "—" : `${Math.round(Number(v) * 1000) / 10} %`);

function Owners({ icao }: { icao: string }) {
  const q = useQuery({ queryKey: [...airportDevAdminKey, "owners", icao], queryFn: () => fetchAirportDevOwners(icao), staleTime: 60_000, refetchOnWindowFocus: false, refetchInterval: false });
  if (q.isPending) return <p className="py-2 text-xs text-muted-foreground"><Loader2 className="mr-1 inline h-3 w-3 animate-spin" />Loading owners…</p>;
  if (q.error) return <p className="py-2 text-xs text-amber">{q.error instanceof Error ? q.error.message : "Read failed"}</p>;
  if (!q.data?.length) return <p className="py-2 text-xs text-muted-foreground">No counted flights in the last 30 days.</p>;
  return <table className="readout mb-2 w-full text-xs">
    <thead className="text-muted-foreground"><tr><th className="text-left">Airlines</th><th className="text-right">Flights</th><th className="text-right">Bar credit</th><th className="text-right">Raw</th><th className="text-right">PAX</th><th className="text-right">Cargo kg</th><th className="text-right">Voided</th></tr></thead>
    <tbody>{q.data.map(o => <tr key={o.owner_id}>
      <td>{o.airlines ?? o.owner_id.slice(0, 8)}</td><td className="text-right">{o.flights}</td><td className="text-right">{pct(o.credit)}</td>
      <td className="text-right">{pct(o.raw)}</td><td className="text-right">{o.pax}</td><td className="text-right">{o.cargo_kg}</td><td className="text-right">{o.voided}</td>
    </tr>)}</tbody>
  </table>;
}

export function AdminAirportDevelopment() {
  const qc = useQueryClient();
  const q = useInfiniteQuery({
    queryKey: [...airportDevAdminKey, "list"],
    queryFn: ({ pageParam }) => fetchAirportDevPage(pageParam),
    initialPageParam: null as AdminAirportDevRow | null,
    getNextPageParam: last => (last.length === 20 ? last[last.length - 1]! : undefined),
    staleTime: 60_000, refetchOnWindowFocus: false, refetchInterval: false,
  });
  const [open, setOpen] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [reason, setReason] = useState("");
  const [level, setLevel] = useState("1");
  const [busy, setBusy] = useState(false);

  async function run(fn: () => Promise<unknown>, msg: string) {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
      toast.success(msg);
      setPending(null); setReason("");
      await qc.invalidateQueries({ queryKey: airportDevAdminKey });
      await qc.invalidateQueries({ queryKey: ["airport-dev"] });
      await qc.invalidateQueries({ queryKey: ["special-ops-map"] });
    } catch (e) { toast.error(e instanceof Error ? e.message : "Action failed"); } finally { setBusy(false); }
  }

  const needsReason = pending?.kind === "freeze" || pending?.kind === "set";
  const canConfirm = !busy && (!needsReason || reason.trim().length >= 3) && (pending?.kind !== "set" || /^\d+$/.test(level));
  function confirm() {
    if (!pending || !canConfirm) return;
    if (pending.kind === "freeze") return void run(() => freezeAirportDev(pending.row.icao, !pending.row.frozen, reason.trim()), pending.row.frozen ? `${pending.row.icao} unfrozen` : `${pending.row.icao} frozen`);
    if (pending.kind === "set") return void run(() => setAirportDevLevel(pending.row.icao, Number(level), reason.trim()), `${pending.row.icao} set to L${level}`);
    return void run(runAirportDevTick, "Daily tick run (level-ups, decay, Special Ops)");
  }

  const rows = q.data?.pages.flat() ?? [];
  return <section className="mt-8">
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
      <h3 className="text-lg font-semibold">Airports with traffic</h3>
      <Button size="sm" variant="outline" onClick={() => setPending({ kind: "tick" })}>Run daily tick now</Button>
    </div>
    <p className="mt-2 text-xs text-muted-foreground">Ordered by level, then bar. An airport appears after its first counted flight. A single dominant owner (top share near 100 %) is the first thing to check before a level-up. The daily tick runs at 03:15 UTC; running it again on the same day only promotes full bars and closes expired ops.</p>
    {q.error ? <p className="mt-4 text-sm text-amber">{q.error instanceof Error ? q.error.message : "Read failed"}</p>
      : q.isPending ? <p className="mt-4 flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Loading airports…</p>
      : !rows.length ? <p className="mt-4 text-sm text-muted-foreground">No airport has counted traffic yet.</p>
      : <div className="mt-3 divide-y divide-border border-y border-border">
        {rows.map(r => <div key={r.icao} className="py-2 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button type="button" className="text-left" onClick={() => setOpen(open === r.icao ? null : r.icao)}>
              <span className="readout text-primary">{r.icao}</span> <span className="font-semibold">{r.name}</span>
              <span className="readout ml-2 text-xs text-muted-foreground">size {r.size} · L{r.level} · bar {pct(r.progress)} · {r.owners_30d} owners / 30 d · top {pct(r.top_owner_share)}{r.active_op ? " · ◉ Special Op" : ""}{r.frozen ? ` · FROZEN (${r.frozen_reason ?? ""})` : ""}</span>
              <span className="readout block text-xs text-muted-foreground">last traffic {fmt(r.last_traffic_at)} · ops cooldown until {fmt(r.ops_cooldown_until)}</span>
            </button>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={() => { setReason(""); setPending({ kind: "freeze", row: r }); }}>{r.frozen ? "Unfreeze" : "Freeze"}</Button>
              <Button size="sm" variant="outline" onClick={() => { setReason(""); setLevel(String(r.level)); setPending({ kind: "set", row: r }); }}>Set level</Button>
            </div>
          </div>
          {open === r.icao && <Owners icao={r.icao} />}
        </div>)}
      </div>}
    {q.hasNextPage && <Button className="mt-3" size="sm" variant="outline" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>{q.isFetchingNextPage && <Loader2 className="animate-spin" />}Load 20 more</Button>}

    <Dialog open={!!pending} onOpenChange={o => { if (!o && !busy) setPending(null); }}>
      <DialogContent>
        <DialogTitle>{pending?.kind === "freeze" ? (pending.row.frozen ? `Unfreeze ${pending.row.icao}?` : `Freeze ${pending.row.icao}?`) : pending?.kind === "set" ? `Set ${pending.row.icao} level` : "Run the daily tick now?"}</DialogTitle>
        <DialogDescription>
          {pending?.kind === "freeze" ? (pending.row.frozen ? "Flights count toward the bar again from now on." : "The bar stops filling and the level cannot rise until unfrozen. Settled flights are not changed.")
            : pending?.kind === "set" ? "The level changes now and the bar starts empty at that level. Published Special Ops and settled flights are not changed."
            : "Promotes full bars, applies decay (if on), closes expired Special Ops and may publish new ones (once per UTC day)."}
        </DialogDescription>
        {pending?.kind === "set" && <label className="text-sm">Level<Input aria-label="Airport level" className="readout mt-2" type="number" min={1} max={10} step={1} value={level} onChange={e => setLevel(e.target.value)} /></label>}
        {needsReason && <label className="text-sm">Reason (logged)<Input aria-label="Reason" className="mt-2" value={reason} maxLength={300} onChange={e => setReason(e.target.value)} /></label>}
        <div className="flex justify-end gap-3">
          <Button variant="outline" disabled={busy} onClick={() => setPending(null)}>Cancel</Button>
          <Button disabled={!canConfirm} onClick={confirm}>{busy && <Loader2 className="animate-spin" />}Confirm</Button>
        </div>
      </DialogContent>
    </Dialog>
  </section>;
}
