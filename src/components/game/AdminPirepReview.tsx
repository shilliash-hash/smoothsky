import { useState } from "react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { formatCr } from "@/lib/rules";
import {
  PIREP_PAGE_SIZE,
  STATE_LABEL,
  cancellationReasonLabel,
  fetchPirepReviewPage,
  hardReasonLabel,
  pirepCodeLabel,
  pirepReviewKey,
  pirepStatusLabel,
  runPirepReviewAction,
  type PirepReviewAction,
  type PirepReviewRow,
  type PirepReviewScope,
} from "@/lib/pirep-review";

/**
 * CR-60: Admin → PIREPs. Mounted only while the tab is open (Radix Tabs unmount inactive panels), so the queue is
 * read on demand: 30 rows per keyset page, staleTime 60 s, no polling, no refetch on focus.
 */
const ACTION_TEXT: Record<PirepReviewAction, { title: string; body: string; button: string; destructive?: boolean }> = {
  DISMISS: { title: "Dismiss flag", body: "The flight stays settled as it is. The flags move to the dismissed list. No money moves.", button: "Dismiss flag" },
  CLAWBACK: {
    title: "Invalidate & Clawback",
    body: "Takes back this flight's revenue with a new FLIGHT_CLAWBACK ledger entry (costs stay). The pilot's commission or personal payout is returned from the pilot wallet as far as it allows. Company cash may go negative. This cannot be undone from the panel.",
    button: "Invalidate & Clawback",
    destructive: true,
  },
  OVERRIDE: {
    title: "Override & Settle",
    body: "Settles the cancelled flight from its frozen quote (revenue minus fuel and fees) with new ledger entries and marks it COMPLETED. The pilot commission is paid by the usual rule. Reputation is not recalculated and the aircraft stays where it is.",
    button: "Override & Settle",
  },
  CONFIRM: { title: "Keep cancelled", body: "Closes the item and keeps the cancellation. No money moves.", button: "Keep cancelled" },
};

export function AdminPirepReview() {
  const qc = useQueryClient();
  const [scope, setScope] = useState<PirepReviewScope>("open");
  const [pending, setPending] = useState<{ row: PirepReviewRow; action: PirepReviewAction } | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const q = useInfiniteQuery({
    queryKey: pirepReviewKey(scope),
    queryFn: ({ pageParam }) => fetchPirepReviewPage(scope, pageParam),
    initialPageParam: null as { at: string; id: string } | null,
    getNextPageParam: (last) => {
      const tail = last[last.length - 1];
      return last.length >= PIREP_PAGE_SIZE && tail ? { at: tail.flagged_at, id: tail.flight_id } : undefined;
    },
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    refetchInterval: false,
  });
  const rows = q.data?.pages.flat() ?? [];

  async function confirm() {
    if (!pending || busy) return;
    setBusy(true);
    try {
      const r = await runPirepReviewAction(pending.row.flight_id, pending.action, note.trim());
      toast.success(
        r.already
          ? `Already reviewed: ${STATE_LABEL[r.state]}`
          : `${pending.row.flight_number}: ${STATE_LABEL[r.state]}${r.amount != null ? ` · ${formatCr(r.amount)}` : ""}`,
      );
      setPending(null);
      setNote("");
      await qc.invalidateQueries({ queryKey: ["admin-pirep-review"] });
      void qc.invalidateQueries({ queryKey: ["admin-attention"] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Action failed");
    } finally {
      setBusy(false);
    }
  }

  if (q.error) return <p className="mt-4 text-sm text-amber">The PIREP review queue appears after migration 0146 is deployed.</p>;
  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-border pb-3">
        <div>
          <h2 className="text-xl font-semibold">PIREPs · flagged &amp; auto-cancelled</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Flagged flights are already settled and paid. Hard cancels happen only with GPS speed / jump evidence, fuel added in flight, missing GPS distance or repeated low burn.
          </p>
        </div>
        <div className="flex gap-2">
          {(["open", "all"] as const).map((s) => (
            <Button key={s} size="sm" variant={scope === s ? "default" : "outline"} onClick={() => setScope(s)}>
              {s === "open" ? "Needs review" : "Last reviewed too"}
            </Button>
          ))}
        </div>
      </div>
      {q.isPending ? (
        <p className="mt-4 flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading PIREPs…</p>
      ) : !rows.length ? (
        <p className="mt-4 text-sm text-muted-foreground">{scope === "open" ? "Nothing to review." : "No flagged or ACARS-cancelled flights yet."}</p>
      ) : (
        <div className="divide-y divide-border">
          {rows.map((row) => <PirepRow key={row.flight_id} row={row} onAction={(action) => { setNote(""); setPending({ row, action }); }} />)}
        </div>
      )}
      {q.hasNextPage && (
        <Button className="mt-4" size="sm" variant="outline" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
          {q.isFetchingNextPage ? "Loading…" : "Load 30 more"}
        </Button>
      )}
      <Dialog open={pending !== null} onOpenChange={(open) => { if (!open && !busy) setPending(null); }}>
        <DialogContent>
          {pending && (
            <>
              <DialogTitle>{ACTION_TEXT[pending.action].title} · {pending.row.flight_number}</DialogTitle>
              <DialogDescription>{ACTION_TEXT[pending.action].body}</DialogDescription>
              <Textarea aria-label="Admin note" maxLength={500} placeholder="Note for the audit trail (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
              <div className="flex justify-end gap-2">
                <Button variant="outline" disabled={busy} onClick={() => setPending(null)}>Cancel</Button>
                <Button variant={ACTION_TEXT[pending.action].destructive ? "destructive" : "default"} disabled={busy} onClick={() => void confirm()}>
                  {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                  {ACTION_TEXT[pending.action].button}
                </Button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function num(n: number | null | undefined, digits = 0) {
  return n == null || !Number.isFinite(Number(n)) ? "—" : Number(n).toFixed(digits);
}

function PirepRow({ row, onAction }: { row: PirepReviewRow; onAction: (a: PirepReviewAction) => void }) {
  const ev = row.tracking_evidence ?? {};
  const open = row.state === "OPEN";
  const flagged = row.kind === "FLAGGED" && row.status === "COMPLETED";
  const cancelled = row.kind === "CANCELLED" && row.status === "CANCELLED";
  const reason = cancellationReasonLabel(row.cancellation_reason);
  const hard = hardReasonLabel(ev.hard_reason);
  const pilot = row.pilot_callsign ? `${row.pilot_callsign}${row.pilot_mode ? ` (${row.pilot_mode.toLowerCase()})` : ""}` : "—";
  return (
    <div className="flex flex-wrap items-start justify-between gap-4 py-4">
      <div className="min-w-0 space-y-1">
        <p className="readout text-primary">
          {row.flight_number} · {row.origin_icao} → {row.destination_icao}
          <span className={cancelled ? "ml-3 text-destructive" : "ml-3 text-amber"}>{pirepStatusLabel(row)}</span>
          {!open && <span className="ml-3 text-muted-foreground">{STATE_LABEL[row.state]}</span>}
        </p>
        <p className="text-xs text-muted-foreground">
          {row.company_name}{row.company_icao ? ` (${row.company_icao})` : ""} · pilot {pilot} · {new Date(row.flagged_at).toLocaleString()}
        </p>
        {(row.codes.length > 0 || reason) && (
          <p className="text-xs">
            {reason && <span className="text-destructive">Cancelled: {reason}{hard ? ` — ${hard}` : ""}. </span>}
            {row.codes.length > 0 && <span className="text-amber">Flags: {row.codes.map(pirepCodeLabel).join(", ")}</span>}
          </p>
        )}
        <p className="readout text-xs text-muted-foreground">
          burn {num(ev.actual_burn_gal, 1)} gal (PIREP {num(ev.pirep_fuel_used_gal, 1)} · server {num(ev.server_burn_gal, 1)} · tanks {num(ev.tank_burn_gal, 1)})
          {" · "}time {num(ev.flight_time_hours, 2)} h · catalogue {num(ev.catalogue_burn_gph)} gph
          {ev.threshold_gal != null && ` · min ${num(ev.threshold_gal, 1)} gal`}
          {" · "}GPS {num(row.tracked_distance_nm, 1)} / {num(ev.route_distance_nm ?? row.distance_nm, 1)} NM
          {ev.resumed ? " · resumed" : ""}
          {ev.limit_kt != null && ` · avg ${num(Number(ev.distance_nm) / Number(ev.real_hours))} kt > ${num(ev.limit_kt)} kt`}
        </p>
        <p className="readout text-xs text-muted-foreground">
          {row.settled_net != null ? `settled net ${formatCr(row.settled_net)}` : row.estimate_net != null ? `frozen quote net ${formatCr(row.estimate_net)}` : ""}
          {row.amount != null && ` · ${row.state === "CLAWED_BACK" ? "clawed back" : "paid"} ${formatCr(row.amount)}`}
          {row.details?.pilot_shortfall ? ` · pilot shortfall ${formatCr(row.details.pilot_shortfall)}` : ""}
          {row.note ? ` · note: ${row.note}` : ""}
        </p>
      </div>
      {open && (
        <div className="flex flex-wrap gap-2">
          {flagged && <Button size="sm" variant="outline" onClick={() => onAction("DISMISS")}>Dismiss flag</Button>}
          {flagged && <Button size="sm" variant="destructive" onClick={() => onAction("CLAWBACK")}>Invalidate &amp; Clawback</Button>}
          {cancelled && <Button size="sm" onClick={() => onAction("OVERRIDE")}>Override &amp; Settle</Button>}
          {cancelled && <Button size="sm" variant="outline" onClick={() => onAction("CONFIRM")}>Keep cancelled</Button>}
        </div>
      )}
    </div>
  );
}
