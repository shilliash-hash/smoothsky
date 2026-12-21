import { useState } from "react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { adminExecuteAccountDeletion, listAccountDeletions, type DeletionPage, type DeletionRow } from "@/lib/legal.functions";
import { fmtUtc } from "@/lib/legal";

/**
 * CR-86: Admin -> Account deletions. Mounted only while the tab is open. Keyset pages of 50 (scheduled_for, user_id),
 * staleTime 60 s, no polling, no focus refetch. "Execute" = anonymise in SQL + soft-delete the Auth identity; retry finishes
 * a failed Auth step (rows with auth pending).
 */
export function AdminAccountDeletions() {
  const qc = useQueryClient();
  const list = useServerFn(listAccountDeletions);
  const execute = useServerFn(adminExecuteAccountDeletion);
  const [status, setStatus] = useState<DeletionRow["status"]>("SCHEDULED");
  const [confirm, setConfirm] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const q = useInfiniteQuery({
    queryKey: ["admin-account-deletions", status],
    initialPageParam: null as { at: string; id: string } | null,
    queryFn: ({ pageParam }) => list({ data: { status, afterAt: pageParam?.at ?? null, afterId: pageParam?.id ?? null } }),
    getNextPageParam: (last: DeletionPage) => {
      const tail = last.rows[last.rows.length - 1];
      return last.rows.length === 50 && tail ? { at: tail.scheduled_for, id: tail.user_id } : undefined;
    },
    staleTime: 60_000, refetchOnWindowFocus: false, refetchInterval: false,
  });
  const rows = q.data?.pages.flatMap(p => p.rows) ?? [];
  const counts = q.data?.pages[0]?.counts;

  async function run(row: DeletionRow) {
    if (busy) return;
    setBusy(row.user_id);
    try {
      await execute({ data: { userId: row.user_id, confirmation: "DELETE" } });
      toast.success("Account anonymised and sign-in deleted");
      await qc.invalidateQueries({ queryKey: ["admin-account-deletions"] });
      void qc.invalidateQueries({ queryKey: ["admin-attention"] });
    } catch (e) { toast.error(e instanceof Error ? e.message : "Action failed"); }
    finally { setBusy(null); }
  }

  return (
    <div className="space-y-5">
      <div>
        <h2 className="border-b border-border pb-3 text-xl font-semibold">Account deletions (CR-86, GDPR art. 17)</h2>
        <p className="mt-2 text-sm text-muted-foreground">Players schedule deletion in Pilot profile → Privacy & data (7-day grace). Complete due requests within one month. Execution anonymises the airline and profile in one SQL transaction (settled flights and ledgers stay) and soft-deletes the sign-in identity. Active flights block it: cancel them first. E-mail requests: use “Delete” in Users & companies (same path).</p>
        {counts && <p className="readout mt-2 text-xs">Scheduled {counts.scheduled} · due {counts.due} · Auth step pending {counts.auth_pending}</p>}
      </div>
      <div className="flex gap-1">{(["SCHEDULED", "DONE", "CANCELLED"] as const).map(s => <Button key={s} size="sm" variant={status === s ? "default" : "outline"} onClick={() => setStatus(s)}>{s}</Button>)}</div>
      <ul className="divide-y divide-border">{rows.map(r => {
        const due = new Date(r.scheduled_for).getTime() <= Date.now();
        const retry = r.status === "DONE" && !r.auth_deleted_at;
        return <li key={r.user_id} className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm">
          <div>
            <span className="readout">{r.email ?? r.user_id.slice(0, 8)}</span> {r.company && <span className="text-muted-foreground">· {r.company}</span>}
            <div className="text-xs text-muted-foreground">requested {fmtUtc(r.requested_at)} · due {fmtUtc(r.scheduled_for)}{r.executed_at ? ` · done ${fmtUtc(r.executed_at)}` : ""}{retry ? " · Auth step pending" : ""}{r.active_flights ? " · ACTIVE FLIGHTS" : ""}</div>
          </div>
          {(r.status === "SCHEDULED" || retry) && <div className="flex gap-2">
            <Input className="w-28" placeholder="DELETE" value={confirm[r.user_id] ?? ""} onChange={e => setConfirm({ ...confirm, [r.user_id]: e.target.value })} />
            <Button size="sm" variant="destructive" disabled={(confirm[r.user_id] ?? "") !== "DELETE" || busy !== null || r.active_flights}
              title={!due && !retry ? "Before the due date: only on the player's explicit request" : undefined} onClick={() => void run(r)}>
              {retry ? "Retry Auth step" : busy === r.user_id ? "Working…" : "Execute"}
            </Button>
          </div>}
        </li>;
      })}</ul>
      {rows.length === 0 && !q.isLoading && <p className="text-sm text-muted-foreground">Nothing here.</p>}
      {q.hasNextPage && <Button size="sm" variant="outline" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>Load more</Button>}
    </div>
  );
}
