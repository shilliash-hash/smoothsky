import { useEffect, useState } from "react";
import { keepPreviousData, useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Loader2, RotateCcw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { SupporterBadge } from "@/components/game/SupporterBadge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { deleteAdminAccount, resetAdminCompany, saveAdminData } from "@/lib/admin.functions";
import { ACCOUNT_TYPES, adminPlayersKey, daysAgo, listAdminPlayers, PLAYER_SORTS, type AccountType, type AdminPlayer, type AdminPlayersPage, type PlayerSort, type PlayerView } from "@/lib/admin-players.functions";
import { displayTerminology } from "@/lib/display-terminology";
import { companyQuery } from "@/lib/game";
import { entryTypeLabel } from "@/lib/ledger-format";
import { formatCr } from "@/lib/rules";

const TYPE_LABEL: Record<AccountType, string> = { AIRLINE: "Airline", FREELANCER: "Freelancer", CONTRACT: "Contract pilot", NONE: "No career yet" };
const day = (iso: string) => new Date(iso).toLocaleDateString("en-US");
const actionLabel = (code: string) => code === "DISPATCH" ? "Flight dispatched" : code === "ACARS" ? "ACARS connected" : entryTypeLabel(code);

/**
 * CR-117: Admin -> Users & companies. Mounted only while the tab is open. Deleted accounts have their own view; the type
 * filter, search, order and counts run in SQL (docs/sql/0212, 0228). Keyset pages of 50, staleTime 5 min, no polling, no focus refetch.
 */
export function AdminPlayers({ viewerUserId, startingCapital }: { viewerUserId: string; startingCapital: number }) {
  const qc = useQueryClient();
  const list = useServerFn(listAdminPlayers);
  const save = useServerFn(saveAdminData);
  const resetCompany = useServerFn(resetAdminCompany);
  const deleteAccount = useServerFn(deleteAdminAccount);
  const [view, setView] = useState<PlayerView>("ACTIVE");
  const [type, setType] = useState<AccountType | null>(null);
  const [sort, setSort] = useState<PlayerSort>("JOINED");
  const [input, setInput] = useState("");
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [action, setAction] = useState<{ kind: "reset" | "delete"; player: AdminPlayer } | null>(null);
  const [confirmation, setConfirmation] = useState("");

  useEffect(() => {
    const timer = setTimeout(() => setSearch(input.trim().toLowerCase()), 400);
    return () => clearTimeout(timer);
  }, [input]);

  const q = useInfiniteQuery({
    queryKey: [...adminPlayersKey, view, type, sort, search],
    initialPageParam: null as { at: string; id: string } | null,
    queryFn: ({ pageParam }) => list({ data: { view, type, sort, search, afterAt: pageParam?.at ?? null, afterId: pageParam?.id ?? null } }),
    getNextPageParam: (last: AdminPlayersPage) => {
      const tail = last.rows[last.rows.length - 1];
      return last.has_more && tail ? { at: tail.sort_at, id: tail.user_id } : undefined;
    },
    placeholderData: keepPreviousData,
    staleTime: 5 * 60_000, refetchOnWindowFocus: false, refetchInterval: false,
  });
  const rows = q.data?.pages.flatMap(p => p.rows) ?? [];
  const counts = q.data?.pages[0]?.counts;
  const deletedView = view === "DELETED";
  // While a new filter loads, the previous rows stay visible but must not be acted on.
  const locked = busy || q.isPlaceholderData;

  const closeDialog = () => { setAction(null); setConfirmation(""); };
  async function setSupporter(player: AdminPlayer, supporter: boolean) {
    if (!player.company_id || locked) return;
    setBusy(true);
    try {
      await save({ data: { kind: "supporter", company: player.company_id, supporter } });
      await qc.invalidateQueries({ queryKey: adminPlayersKey });
      if (player.user_id === viewerUserId) void qc.invalidateQueries({ queryKey: companyQuery.queryKey });
      toast.success("Changes saved");
    } catch (e) { toast.error(e instanceof Error ? displayTerminology(e.message) : "Save failed"); }
    finally { setBusy(false); }
  }
  async function confirmAction() {
    if (!action || busy) return;
    setBusy(true);
    try {
      if (action.kind === "reset") {
        if (!action.player.company_id) throw new Error("Company not found");
        await resetCompany({ data: { companyId: action.player.company_id, confirmation: "RESET" } });
        toast.success("Company reset to a fresh start");
      } else {
        await deleteAccount({ data: { userId: action.player.user_id, confirmation: "DELETE" } });
        toast.success("Account anonymised and moved to Deleted");
      }
      closeDialog();
    } catch (e) { toast.error(e instanceof Error ? displayTerminology(e.message) : "Action failed"); }
    finally {
      await qc.invalidateQueries();
      setBusy(false);
    }
  }

  const label = (u: AdminPlayer) => u.username ?? `Deleted ${u.user_id.slice(0, 8)}`;
  const isReset = action?.kind === "reset";
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <h2 className="text-xl font-semibold">Registered players</h2>
          <div className="flex gap-1" role="group" aria-label="Account status">
            {([["ACTIVE", "Active"], ["DELETED", "Deleted"]] as const).map(([id, text]) =>
              <Button key={id} size="sm" variant={view === id ? "default" : "outline"} aria-pressed={view === id} onClick={() => { setView(id); setType(null); if (id === "DELETED") setSort("JOINED"); }}>
                {text}{counts ? ` · ${counts[id]}` : ""}
              </Button>)}
          </div>
        </div>
        <Input aria-label="Search players" placeholder="Search players or companies" className="max-w-sm" maxLength={100} value={input} onChange={e => setInput(e.target.value)} />
      </div>
      <div className="mt-3 flex flex-wrap gap-1" role="group" aria-label="Account type">
        <Button size="sm" variant={type === null ? "secondary" : "ghost"} aria-pressed={type === null} onClick={() => setType(null)}>All types</Button>
        {ACCOUNT_TYPES.map(t =>
          <Button key={t.id} size="sm" variant={type === t.id ? "secondary" : "ghost"} aria-pressed={type === t.id} onClick={() => setType(t.id)}>
            {t.label}{counts && !q.isPlaceholderData ? ` · ${counts.types[t.id]}` : ""}
          </Button>)}
      </div>
      {!deletedView && <div className="mt-1 flex flex-wrap items-center gap-1" role="group" aria-label="Order">
        <span className="px-3 text-sm text-muted-foreground">Order</span>
        {PLAYER_SORTS.map(s => <Button key={s.id} size="sm" variant={sort === s.id ? "secondary" : "ghost"} aria-pressed={sort === s.id} onClick={() => setSort(s.id)}>{s.label}</Button>)}
      </div>}
      {deletedView && <p className="mt-3 text-sm text-muted-foreground">Personal data is already removed. Closed airlines, settled flights and ledgers stay as history.</p>}
      {q.isError && <p className="mt-4 text-sm text-destructive">{displayTerminology(q.error.message)}</p>}
      <div className={`mt-5 overflow-x-auto ${q.isPlaceholderData ? "opacity-60" : ""}`}>
        <table className="w-full min-w-[1120px] text-left text-sm [&_th]:pr-4 [&_td]:pr-4">
          <thead className="text-muted-foreground">
            <tr>
              <th className="py-3">Player</th><th>Type</th><th>Company</th><th>ICAO</th><th>Balance</th><th>Fleet</th><th>Joined</th>
              {!deletedView && <th title="Later of the last game action and the last visit to the site (about 1 hour accurate)">Last active</th>}
              {deletedView ? <th>Deleted</th> : <th className="px-3">Supporter</th>}
              <th className="pl-3">Actions</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(u => (
              <tr key={u.user_id} className="border-t border-border">
                <td className="py-4">
                  {label(u)}
                  {u.callsign && u.callsign !== u.username && <span className="text-muted-foreground"> · {u.callsign}</span>}
                  {u.email && <div className="text-xs text-muted-foreground">{u.email}</div>}
                  {u.deletion_due && <div className="text-xs text-amber">Deletion scheduled {day(u.deletion_due)}</div>}
                </td>
                <td className="whitespace-nowrap">{TYPE_LABEL[u.account_type]}</td>
                <td>{u.company_name ?? (u.roster_company ? <span className="text-muted-foreground">Flies for {u.roster_company}</span> : "No company")}</td>
                <td className="readout">{u.icao_code ?? "—"}</td>
                <td className="readout whitespace-nowrap">{u.company_id ? formatCr(Number(u.balance)) : "—"}</td>
                <td>{u.fleet_count}</td>
                <td className="whitespace-nowrap">{day(u.joined_at)}</td>
                {!deletedView && <td className="whitespace-nowrap">
                  {u.last_active_at ? <span title={new Date(u.last_active_at).toLocaleString("en-US")}>{daysAgo(u.last_active_at)}</span> : "Never"}
                  <div className="text-xs text-muted-foreground">{u.last_action_at && u.last_action ? <span title={new Date(u.last_action_at).toLocaleString("en-US")}>{actionLabel(u.last_action)} · {day(u.last_action_at)}</span> : "No game action yet"}</div>
                </td>}
                {deletedView
                  ? <td className="whitespace-nowrap">{u.deleted_at ? day(u.deleted_at) : "—"}</td>
                  : <td className="px-3"><div className="flex items-center gap-2"><Switch aria-label={`Supporter ${u.icao_code ?? label(u)}`} checked={u.is_supporter} disabled={locked || !u.company_id} onCheckedChange={v => void setSupporter(u, v)} />{u.is_supporter && <SupporterBadge />}</div></td>}
                <td className="pl-3">
                  {u.user_id === viewerUserId ? <span className="whitespace-nowrap text-xs text-muted-foreground">Your account</span>
                    : deletedView ? (u.auth_pending
                      ? <Button variant="destructive" size="sm" disabled={locked} onClick={() => { setAction({ kind: "delete", player: u }); setConfirmation(""); }}><Trash2 />Finish deletion</Button>
                      : <span className="text-xs text-muted-foreground">—</span>)
                    : <div className="flex gap-2">
                      {u.company_id && <Button variant="outline" size="sm" className="border-amber/50 text-amber hover:bg-amber/10 hover:text-amber" disabled={locked} aria-label={`Reset company ${u.icao_code}`} onClick={() => { setAction({ kind: "reset", player: u }); setConfirmation(""); }}><RotateCcw />Reset</Button>}
                      <Button variant="destructive" size="sm" disabled={locked} aria-label={`Delete player ${label(u)}`} onClick={() => { setAction({ kind: "delete", player: u }); setConfirmation(""); }}><Trash2 />Delete</Button>
                    </div>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {q.isLoading && <p className="mt-4 text-sm text-muted-foreground">Loading players…</p>}
      {q.isSuccess && !q.isPlaceholderData && rows.length === 0 && <p className="mt-4 text-sm text-muted-foreground">No accounts match.</p>}
      {q.hasNextPage && !q.isPlaceholderData && <Button className="mt-4" size="sm" variant="outline" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>Load more</Button>}

      <Dialog open={action !== null} onOpenChange={open => { if (!open && !busy) closeDialog(); }}>
        <DialogContent>
          <DialogTitle>{isReset ? "Reset company?" : "Permanently delete player?"}</DialogTitle>
          <DialogDescription>
            {action && (isReset
              ? <>Reset {action.player.company_name} ({action.player.icao_code}) to {formatCr(startingCapital)}. All company aircraft, leases, FBOs, stakes, flights and financial history will be permanently removed. When private aircraft for owners are on, the private aircraft and private account are lost too. The company name, ICAO code, home base and player account remain.</>
              : <>Permanently delete {label(action.player)}{action.player.email ? ` (${action.player.email})` : ""}: the sign-in account, e-mail and callsign are removed and the company is closed under an anonymous name; its ICAO code becomes free for others. Settled flights and ledgers stay. The account moves to the Deleted list. This cannot be undone.</>)}
          </DialogDescription>
          <label className="text-sm">Type {isReset ? "RESET" : "DELETE"} to confirm<Input aria-label="Player action confirmation" autoComplete="off" value={confirmation} disabled={busy} onChange={e => setConfirmation(e.target.value)} className="mt-2" /></label>
          <div className="flex justify-end gap-3">
            <Button variant="outline" disabled={busy} onClick={closeDialog}>Cancel</Button>
            <Button variant={isReset ? "outline" : "destructive"} className={isReset ? "border-amber/50 text-amber hover:bg-amber/10 hover:text-amber" : ""} disabled={busy || confirmation !== (isReset ? "RESET" : "DELETE")} onClick={() => void confirmAction()}>{busy && <Loader2 className="animate-spin" />}{isReset ? "Confirm company reset" : "Confirm account deletion"}</Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
