import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Button } from "@/components/ui/button";
import { biggestLoss, formatMedian, funnelRows } from "@/lib/admin-funnel";
import { getActivationFunnel } from "@/lib/admin-funnel.functions";
import { displayTerminology } from "@/lib/display-terminology";

/** CR-118: Admin -> Players & moderation -> Activation funnel. Mounted only while the tab is open; one read for all periods, staleTime 15 min, no polling. */
export function AdminActivationFunnel() {
  const load = useServerFn(getActivationFunnel);
  const [days, setDays] = useState<number | null>(30);
  const q = useQuery({
    queryKey: ["admin-activation-funnel"], queryFn: () => load(),
    staleTime: 15 * 60_000, refetchOnWindowFocus: false, refetchInterval: false,
  });
  const current = q.data?.windows.find(w => w.days === days);
  const rows = current ? funnelRows(current.steps) : [];
  const worst = biggestLoss(rows);
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
        <h2 className="text-xl font-semibold">Activation funnel (CR-118)</h2>
        <div className="flex gap-1" role="group" aria-label="Accounts created in">
          {([[7, "Last 7 days"], [30, "Last 30 days"], [null, "All time"]] as const).map(([value, text]) =>
            <Button key={text} size="sm" variant={days === value ? "default" : "outline"} aria-pressed={days === value} onClick={() => setDays(value)}>{text}</Button>)}
        </div>
      </div>
      <p className="mt-2 text-sm text-muted-foreground">
        How far accounts created in this period have got. A step counts only when all earlier steps are done. Deleted accounts and administrators are left out; web simulation flights are not PIREPs.
      </p>
      {q.isError && <p className="mt-4 text-sm text-destructive">{displayTerminology(q.error.message)}</p>}
      {q.isPending && <p className="mt-4 text-sm text-muted-foreground" role="status">Loading…</p>}
      {current && (rows[0]?.accounts === 0
        ? <p className="mt-6 text-sm text-muted-foreground">No accounts were created in this period.</p>
        : <div className="mt-5 overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-sm [&_td]:pr-4 [&_th]:pr-4">
            <thead className="text-muted-foreground">
              <tr><th className="py-2 font-medium">Step</th><th className="w-2/5 font-medium">Share of accounts</th><th className="font-medium">Accounts</th><th className="font-medium">Lost here</th><th className="font-medium">Median time since sign-up</th></tr>
            </thead>
            <tbody>
              {rows.map(row => (
                <tr key={row.id} className="border-t border-border">
                  <td className="whitespace-nowrap py-3">{row.label}</td>
                  <td>
                    <div className="flex items-center gap-3">
                      <div className="h-2 flex-1 rounded-sm bg-muted" aria-hidden="true"><div className="h-2 rounded-sm bg-primary" style={{ width: `${row.ofAll}%` }} /></div>
                      <span className="readout w-12 text-right">{row.ofAll}%</span>
                    </div>
                  </td>
                  <td className="readout">{row.accounts}</td>
                  <td className={`readout ${worst?.id === row.id ? "text-amber" : "text-muted-foreground"}`}>{row.lost > 0 ? `−${row.lost}` : "—"}</td>
                  <td className="readout">{formatMedian(row.median_hours)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>)}
      {q.data && current && <div className="mt-4 space-y-1 text-xs text-muted-foreground">
        {current.fresh_48h > 0 && <p>{current.fresh_48h} of these accounts are less than 48 hours old and may still move on.</p>}
        <p>Approved for the beta but without an account yet: {q.data.invited_no_account}.</p>
        <p>Calculated {new Date(q.data.generated_at).toLocaleString("en-US")}. Refreshes when you open this section again after 15 minutes.</p>
      </div>}
    </div>
  );
}
