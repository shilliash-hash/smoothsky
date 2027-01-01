import { Fragment, useEffect, useState } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { approveBetaAccess, approveNextBeta, getBetaSignals, listBetaAccess, resendBetaInvite, revokeBetaAccess, setBetaLimit } from "@/lib/beta-access.functions";
import { BETA_APPROVE_NEXT_MAX, BETA_PAGE_SIZE, FLAG_LABEL, betaAccessKey, isEmailLike, type BetaListPage, type BetaRow, type BetaStatus } from "@/lib/beta-access";
import { adminSiteSettingsQuery } from "@/lib/site-settings";
import { setSiteSetting } from "@/lib/site-settings.functions";

/**
 * CR-67b / CR-90: Admin -> Beta. Mounted only while the tab is open. One keyset page (50 rows) per request, staleTime 60 s,
 * no polling, no refetch on focus. Counters and limits arrive with the first page only; the risk signals of one request are
 * loaded on click. Approve = one atomic admin RPC (docs/sql/0158, 0185) + the invitation e-mail (Resend, server side).
 */
const fmt = (v: string | null) => (v ? new Date(v).toISOString().slice(0, 16).replace("T", " ") + "Z" : "—");
const TABS: { s: BetaStatus; label: (n: number | undefined) => string }[] = [
  { s: "PENDING", label: n => `Requests${n !== undefined ? ` · ${n}` : ""}` },
  { s: "APPROVED", label: n => `Approved${n !== undefined ? ` · ${n}` : ""}` },
  { s: "REJECTED", label: n => `Rejected / revoked${n !== undefined ? ` · ${n}` : ""}` },
];

function Signals({ email }: { email: string }) {
  const q = useQuery({ queryKey: ["admin-beta-signals", email], queryFn: () => getBetaSignals({ data: { email } }), staleTime: 5 * 60_000, refetchOnWindowFocus: false });
  if (q.isLoading) return <p className="text-xs text-muted-foreground">Loading…</p>;
  if (q.error || !q.data) return <p className="text-xs text-destructive">{q.error instanceof Error ? q.error.message : "No data"}</p>;
  const d = q.data;
  const list = (title: string, items?: { email: string; status: string; created_at: string }[]) => items && items.length > 0 && (
    <div><p className="font-medium">{title}</p><ul className="text-muted-foreground">{items.map(i => <li key={i.email}>{i.email} · {i.status.toLowerCase()} · {fmt(i.created_at)}</li>)}</ul></div>);
  return (
    <div className="space-y-2 text-xs">
      {d.message && <div><p className="font-medium">Message</p><p className="whitespace-pre-wrap text-muted-foreground">{d.message}</p></div>}
      {list("Other requests from the same mailbox", d.same_canonical)}
      {list("Other requests from the same network (30 days)", d.same_ip_30d)}
      {d.accounts && d.accounts.length > 0 && <div><p className="font-medium">Existing account</p><ul className="text-muted-foreground">{d.accounts.map(a => <li key={a.user_id}>{a.company ?? "no airline yet"}</li>)}</ul></div>}
      {d.recently_deleted && <p className="text-destructive">An account with this address was deleted in the last 12 months.</p>}
      {!d.message && !d.same_canonical?.length && !d.same_ip_30d?.length && !d.accounts?.length && !d.recently_deleted && <p className="text-muted-foreground">No signals.</p>}
    </div>
  );
}

export function AdminBetaAccess() {
  const qc = useQueryClient();
  const [status, setStatus] = useState<BetaStatus>("PENDING");
  const [email, setEmail] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [nextN, setNextN] = useState(10);
  const [caps, setCaps] = useState<{ daily_approval_cap: string; pending_cap: string; ip_daily_limit: string }>({ daily_approval_cap: "", pending_cap: "", ip_daily_limit: "" });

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
  const settings = useQuery({ ...adminSiteSettingsQuery });
  const rows = q.data?.pages.flatMap(p => p.rows) ?? [];
  const counts = q.data?.pages[0]?.counts ?? undefined;
  const limits = q.data?.pages[0]?.limits ?? undefined;
  useEffect(() => { if (limits) setCaps({ daily_approval_cap: String(limits.daily_approval_cap), pending_cap: String(limits.pending_cap), ip_daily_limit: String(limits.ip_daily_limit) }); }, [limits?.daily_approval_cap, limits?.pending_cap, limits?.ip_daily_limit]); // eslint-disable-line react-hooks/exhaustive-deps
  const refresh = () => { void qc.invalidateQueries({ queryKey: ["admin-attention"] }); return qc.invalidateQueries({ queryKey: ["admin-beta-access"] }); };
  const requestsOn = settings.data?.["beta_requests_enabled"]?.value === true;
  const invitesOn = settings.data?.["beta_admin_invites_enabled"]?.value !== false; // default on until 0185 is run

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
  const toggle = (key: "beta_requests_enabled" | "beta_admin_invites_enabled", value: boolean) => run("sw:" + key, async () => {
    await setSiteSetting({ data: { key, value } });
    await Promise.all([qc.invalidateQueries({ queryKey: ["admin-site-settings"] }), qc.invalidateQueries({ queryKey: ["site-settings"] })]);
    toast.success(`${key === "beta_requests_enabled" ? "Public request form" : "Manual invitations"}: ${value ? "ON" : "OFF"}`);
  });
  const saveCaps = () => run("caps", async () => {
    if (!limits) return;
    for (const k of ["daily_approval_cap", "pending_cap", "ip_daily_limit"] as const) {
      const v = Number(caps[k]);
      if (!Number.isInteger(v) || v < 0) throw new Error(`Invalid value for ${k}`);
      if (v !== limits[k]) await setBetaLimit({ data: { key: k, value: v } });
    }
    toast.success("Limits saved"); await refresh();
  });
  const approveNext = () => run("next", async () => {
    const r = await approveNextBeta({ data: { n: nextN } });
    if (r.approved === 0) toast.info(r.approvedToday >= r.cap ? `Daily approval cap reached (${r.approvedToday}/${r.cap})` : "No clean requests to approve (flagged ones need a manual decision)");
    else if (r.failed.length) toast.warning(`Approved ${r.approved}, e-mailed ${r.sent}. Not sent: ${r.failed.map(f => f.email).join(", ")} — use "Resend invite" in Approved.`);
    else toast.success(`Approved and e-mailed ${r.sent} (today ${r.approvedToday}/${r.cap})`);
    await refresh();
  });

  return (
    <div className="space-y-5">
      <div>
        <h2 className="border-b border-border pb-3 text-xl font-semibold">Player access: queue and approvals (CR-67, CR-90, CR-140)</h2>
        <p className="mt-2 text-sm text-muted-foreground">Only approved e-mail addresses can create an account (Auth hook <span className="readout">hook_before_user_created</span>). Players ask on <span className="readout">/request-access</span>; you approve, approve only people who have joined Discord and said hello there; they get an invitation and register with exactly that address. Existing accounts are not affected. One approval uses two e-mails (invitation + account confirmation), so the daily cap follows the Resend plan (free: 100 e-mails per day).</p>
      </div>

      <div className="flex flex-wrap items-center gap-x-8 gap-y-3 rounded-md border border-border p-3 text-sm">
        <label className="flex items-center gap-2"><Switch checked={requestsOn} disabled={busy !== null || settings.isLoading} onCheckedChange={v => void toggle("beta_requests_enabled", v)} aria-label="Public request form" />Public request form <span className="readout text-xs">{requestsOn ? "ON" : "OFF"}</span></label>
        <label className="flex items-center gap-2"><Switch checked={invitesOn} disabled={busy !== null || settings.isLoading} onCheckedChange={v => void toggle("beta_admin_invites_enabled", v)} aria-label="Manual invitations" />Manual invitations <span className="readout text-xs">{invitesOn ? "ON" : "OFF"}</span></label>
        {settings.error && <span className="text-xs text-destructive">Switches unavailable: run docs/sql/0185 first.</span>}
      </div>

      {limits && (
        <div className="flex flex-wrap items-end gap-3 text-sm">
          <p className="readout text-xs uppercase text-muted-foreground">Approved today {limits.approved_today} / {limits.daily_approval_cap}</p>
          <label className="text-xs">Daily approvals<Input className="mt-1 w-24" inputMode="numeric" value={caps.daily_approval_cap} onChange={e => setCaps(c => ({ ...c, daily_approval_cap: e.target.value }))} /></label>
          <label className="text-xs">Queue limit<Input className="mt-1 w-24" inputMode="numeric" value={caps.pending_cap} onChange={e => setCaps(c => ({ ...c, pending_cap: e.target.value }))} /></label>
          <label className="text-xs">Requests / IP / 24 h<Input className="mt-1 w-24" inputMode="numeric" value={caps.ip_daily_limit} onChange={e => setCaps(c => ({ ...c, ip_daily_limit: e.target.value }))} /></label>
          <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void saveCaps()}>Save limits</Button>
        </div>
      )}

      {invitesOn && (
        <form className="flex flex-wrap items-end gap-3" onSubmit={e => { e.preventDefault(); if (isEmailLike(email)) void approve(email, note); }}>
          <label className="text-sm">E-mail<Input className="mt-1 w-72" type="email" placeholder="pilot@example.com" value={email} onChange={e => setEmail(e.target.value)} /></label>
          <label className="text-sm">Note (optional)<Input className="mt-1 w-64" maxLength={300} placeholder="who / where from" value={note} onChange={e => setNote(e.target.value)} /></label>
          <Button type="submit" disabled={!isEmailLike(email) || busy !== null}>{busy?.startsWith("approve:") ? <Loader2 className="animate-spin" /> : null}Approve &amp; send invite</Button>
        </form>
      )}

      <div className="flex flex-wrap items-center gap-2 text-sm">
        {TABS.map(t => (
          <Button key={t.s} size="sm" variant={status === t.s ? "default" : "outline"} onClick={() => { setStatus(t.s); setOpen(null); }}>
            {t.label(counts ? (t.s === "PENDING" ? counts.pending : t.s === "APPROVED" ? counts.approved : counts.rejected) : undefined)}
          </Button>
        ))}
        {status === "PENDING" && (
          <span className="ml-auto flex items-center gap-2">
            <select aria-label="How many to approve" className="h-8 rounded-md border border-input bg-background px-2 text-sm" value={nextN} onChange={e => setNextN(Number(e.target.value))}>
              {[5, 10, BETA_APPROVE_NEXT_MAX].map(n => <option key={n} value={n}>{n}</option>)}
            </select>
            <Button size="sm" disabled={busy !== null || rows.length === 0} onClick={() => void approveNext()}>{busy === "next" ? <Loader2 className="animate-spin" /> : null}Approve next (no flags)</Button>
          </span>
        )}
      </div>

      {q.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : q.error ? <p className="text-sm text-destructive">{q.error instanceof Error ? q.error.message : "Could not load the list"}</p> : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="readout text-xs uppercase text-muted-foreground"><tr><th className="py-2">E-mail</th><th>Request</th><th>Flags</th><th>Added</th>{status === "APPROVED" && <th>Invite sent</th>}<th className="text-right">Actions</th></tr></thead>
            <tbody>
              {rows.map((r: BetaRow) => (
                <Fragment key={r.email}>
                  <tr className="border-t border-border">
                    <td className="py-2">{r.email}{r.request_count > 1 && <span className="readout ml-1 text-[10px] text-muted-foreground">×{r.request_count}</span>}{r.source === "FORM" && <span className="block text-xs text-muted-foreground">Discord: {r.discord_name ? <span className="text-foreground">{r.discord_name}</span> : "not given"}</span>}</td>
                    <td className="max-w-[16rem] truncate text-muted-foreground" title={[r.sim_platform, r.heard_from, r.ref_slug ? `ref ${r.ref_slug}` : null, r.note].filter(Boolean).join(" · ")}>
                      {r.source === "FORM" ? [r.sim_platform, r.heard_from, r.ref_slug ? `ref ${r.ref_slug}` : null].filter(Boolean).join(" · ") || "—" : (r.note ?? "added by admin")}
                    </td>
                    <td className="text-xs">{r.risk_flags.length ? r.risk_flags.map(f => <span key={f} title={FLAG_LABEL[f] ?? f} className="mr-1 rounded border border-destructive/50 px-1 text-destructive">{f}</span>) : <span className="text-muted-foreground">—</span>}</td>
                    <td className="readout text-xs">{fmt(r.created_at)}</td>
                    {status === "APPROVED" && <td className="readout text-xs">{r.invited_at ? fmt(r.invited_at) : "not sent"}</td>}
                    <td className="space-x-2 py-1 text-right">
                      {r.source === "FORM" && <Button size="sm" variant="ghost" onClick={() => setOpen(open === r.email ? null : r.email)}>{open === r.email ? "Hide" : "Check"}</Button>}
                      {r.status === "APPROVED" ? (<>
                        <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void run("resend:" + r.email, async () => { const x = await resendBetaInvite({ data: { email: r.email } }); mailToast(r.email, x.mail); await refresh(); })}>Resend invite</Button>
                        <Button size="sm" variant="outline" className="border-destructive/50 text-destructive" disabled={busy !== null} onClick={() => void run("revoke:" + r.email, async () => { await revokeBetaAccess({ data: { email: r.email } }); toast.success(`Revoked ${r.email} (an existing account keeps working; this blocks new sign-ups)`); await refresh(); })}>Revoke</Button>
                      </>) : r.status === "PENDING" ? (<>
                        <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void approve(r.email)}>Approve</Button>
                        <Button size="sm" variant="outline" className="border-destructive/50 text-destructive" disabled={busy !== null} onClick={() => void run("reject:" + r.email, async () => { await revokeBetaAccess({ data: { email: r.email } }); toast.success(`Rejected ${r.email}`); await refresh(); })}>Reject</Button>
                      </>) : <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void approve(r.email)}>Approve again</Button>}
                    </td>
                  </tr>
                  {open === r.email && <tr className="bg-muted/20"><td colSpan={6} className="px-3 py-2"><Signals email={r.email} /></td></tr>}
                </Fragment>
              ))}
              {rows.length === 0 && <tr><td colSpan={6} className="py-6 text-center text-muted-foreground">Nothing here.</td></tr>}
            </tbody>
          </table>
          {q.hasNextPage && <Button className="mt-3" variant="outline" size="sm" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>{q.isFetchingNextPage ? "Loading…" : "Load more"}</Button>}
        </div>
      )}
    </div>
  );
}
