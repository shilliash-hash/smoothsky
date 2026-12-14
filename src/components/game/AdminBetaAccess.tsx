import { useState } from "react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { approveBetaAccess, listBetaAccess, resendBetaInvite, revokeBetaAccess } from "@/lib/beta-access.functions";
import { BETA_PAGE_SIZE, betaAccessKey, isEmailLike, type BetaListPage, type BetaRow } from "@/lib/beta-access";

/**
 * CR-67b: Admin -> Beta. Mounted only while the tab is open. One keyset page (50 rows) per request, staleTime 60 s,
 * no polling, no refetch on focus. Approve = one atomic admin RPC (docs/sql/0158) + the invitation e-mail (Resend, server side).
 */
const fmt = (v: string | null) => (v ? new Date(v).toISOString().slice(0, 16).replace("T", " ") + "Z" : "—");

export function AdminBetaAccess() {
  const qc = useQueryClient();
  const [status, setStatus] = useState<BetaRow["status"]>("APPROVED");
  const [email, setEmail] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  const q = useInfiniteQuery({
    queryKey: betaAccessKey(status),
    initialPageParam: null as { created: string; email: string } | null,
    queryFn: ({ pageParam }) => listBetaAccess({ data: { status, afterCreated: pageParam?.created ?? null, afterEmail: pageParam?.email ?? null } }),
    getNextPageParam: (last: BetaListPage) => {
      const tail = last.rows[last.rows.length - 1];
      return last.rows.length === BETA_PAGE_SIZE && tail ? { created: tail.created_at, email: tail.email } : undefined;
    },
    staleTime: 60_000, refetchOnWindowFocus: false, refetchInterval: false,
  });
  const rows = q.data?.pages.flatMap(p => p.rows) ?? [];
  const counts = q.data?.pages[0]?.counts;
  const refresh = () => qc.invalidateQueries({ queryKey: ["admin-beta-access"] });

  async function run(key: string, fn: () => Promise<void>) {
    if (busy) return;
    setBusy(key);
    try { await fn(); } catch (e) { toast.error(e instanceof Error ? e.message : "Action failed"); } finally { setBusy(null); }
  }
  const mailToast = (addr: string, mail: { sent: boolean; reason?: string }) =>
    mail.sent ? toast.success(`Approved — invitation sent to ${addr}`)
              : toast.warning(`Approved ${addr}, but the e-mail was not sent (${mail.reason ?? "unknown"}). Use "Resend invite".`);

  const approve = (addr: string, n?: string) => run("approve:" + addr, async () => {
    const r = await approveBetaAccess({ data: { email: addr.trim().toLowerCase(), note: n?.trim() || undefined, send: true } });
    mailToast(addr, r.mail); setEmail(""); setNote(""); await refresh();
  });

  return (
    <div className="space-y-5">
      <div>
        <h2 className="border-b border-border pb-3 text-xl font-semibold">Closed beta access (CR-67)</h2>
        <p className="mt-2 text-sm text-muted-foreground">Only approved e-mail addresses can create an account (Auth hook <span className="readout">hook_before_user_created</span>). Approve an address and the player gets an invitation e-mail; they register with exactly that address and confirm it with the link. Existing accounts are not affected.</p>
      </div>

      <form className="flex flex-wrap items-end gap-3" onSubmit={e => { e.preventDefault(); if (isEmailLike(email)) void approve(email, note); }}>
        <label className="text-sm">E-mail<Input className="mt-1 w-72" type="email" placeholder="pilot@example.com" value={email} onChange={e => setEmail(e.target.value)} /></label>
        <label className="text-sm">Note (optional)<Input className="mt-1 w-64" maxLength={300} placeholder="who / where from" value={note} onChange={e => setNote(e.target.value)} /></label>
        <Button type="submit" disabled={!isEmailLike(email) || busy !== null}>{busy?.startsWith("approve:") ? <Loader2 className="animate-spin" /> : null}Approve &amp; send invite</Button>
      </form>

      <div className="flex items-center gap-2 text-sm">
        {(["APPROVED", "REJECTED"] as const).map(s => (
          <Button key={s} size="sm" variant={status === s ? "default" : "outline"} onClick={() => setStatus(s)}>
            {s === "APPROVED" ? "Approved" : "Revoked"}{counts ? ` · ${s === "APPROVED" ? counts.approved : counts.rejected}` : ""}
          </Button>
        ))}
      </div>

      {q.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : q.error ? <p className="text-sm text-destructive">{q.error instanceof Error ? q.error.message : "Could not load the list"}</p> : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="readout text-xs uppercase text-muted-foreground"><tr><th className="py-2">E-mail</th><th>Note</th><th>Added</th><th>Invite sent</th><th className="text-right">Actions</th></tr></thead>
            <tbody>
              {rows.map(r => (
                <tr key={r.email} className="border-t border-border">
                  <td className="py-2">{r.email}</td>
                  <td className="max-w-[16rem] truncate text-muted-foreground" title={r.note ?? ""}>{r.note ?? "—"}</td>
                  <td className="readout text-xs">{fmt(r.created_at)}</td>
                  <td className="readout text-xs">{r.status === "APPROVED" ? (r.invited_at ? fmt(r.invited_at) : "not sent") : "—"}</td>
                  <td className="space-x-2 py-1 text-right">
                    {r.status === "APPROVED" ? (<>
                      <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void run("resend:" + r.email, async () => { const x = await resendBetaInvite({ data: { email: r.email } }); mailToast(r.email, x.mail); await refresh(); })}>Resend invite</Button>
                      <Button size="sm" variant="outline" className="border-destructive/50 text-destructive" disabled={busy !== null} onClick={() => void run("revoke:" + r.email, async () => { await revokeBetaAccess({ data: { email: r.email } }); toast.success(`Revoked ${r.email} (an existing account keeps working; this blocks new sign-ups)`); await refresh(); })}>Revoke</Button>
                    </>) : <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void approve(r.email)}>Approve again</Button>}
                  </td>
                </tr>
              ))}
              {rows.length === 0 && <tr><td colSpan={5} className="py-6 text-center text-muted-foreground">Nothing here.</td></tr>}
            </tbody>
          </table>
          {q.hasNextPage && <Button className="mt-3" variant="outline" size="sm" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>{q.isFetchingNextPage ? "Loading…" : "Load more"}</Button>}
        </div>
      )}
    </div>
  );
}
