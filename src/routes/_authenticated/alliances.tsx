import { createFileRoute, redirect } from "@tanstack/react-router";
import { useInfiniteQuery, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Handshake, Loader2, Shield, Trophy } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { AppShell } from "@/components/game/AppShell";
import { AllianceCrew } from "@/components/game/AllianceCrew";
import { CompanyDossier } from "@/components/game/CompanyDossier";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { companyQuery } from "@/lib/game";
import { isFreelancer } from "@/lib/freelancer";
import {
  allianceDirectoryKey, allianceDirectoryQuery, allianceKey, allianceMineKey, allianceQuery, createAlliance, cooldownLabel, disbandAlliance, fmtPoints,
  inviteByIcao, kickMember, leaveAlliance, markNoticeSeen, myAllianceQuery, normalizeTag, respondToInvite, roleLabel, transferLead, validateAllianceForm,
  type AllianceDetail, type AllianceMemberRow, type MyAlliance,
} from "@/lib/alliances";

export const Route = createFileRoute("/_authenticated/alliances")({
  loader: async ({ context }) => { if (isFreelancer(await context.queryClient.ensureQueryData(companyQuery))) throw redirect({ to: "/dashboard" }); },
  head: () => ({ meta: [
    { title: "Alliances — SmoothSky" },
    { name: "description", content: "Join forces with other SmoothSky airlines: shared name, season Alliance Cup and trophies. No shared money." },
  ] }),
  component: AlliancesPage,
});

type Confirm =
  | { kind: "leave" } | { kind: "disband" }
  | { kind: "kick"; member: AllianceMemberRow } | { kind: "lead"; member: AllianceMemberRow };

const Ok = (m: MyAlliance | undefined) => (m && m.enabled && !("no_airline" in m) ? m : null);
const errMsg = (e: unknown) => (e && typeof e === "object" && "message" in e ? String((e as { message: unknown }).message) : "Action failed");

function AlliancesPage() {
  const { data: company } = useSuspenseQuery(companyQuery);
  const mine = useQuery(myAllianceQuery);
  const m = mine.data;
  return <AppShell company={company}>
    <div>
      <p className="readout flex items-center gap-2 text-xs uppercase text-amber"><Handshake className="h-4 w-4" />Alliances</p>
      <h1 className="mt-2 text-3xl font-semibold">Alliances</h1>
      <p className="mt-2 max-w-3xl text-sm text-muted-foreground">An alliance is up to six airlines flying under one banner: a shared name and tag, a season Alliance Cup and trophies. No money is ever shared between members, and one airline per airport inside an alliance keeps the network wide.</p>
    </div>
    {mine.isLoading && <p className="py-10 text-center text-muted-foreground">Loading…</p>}
    {mine.isError && <p className="py-10 text-center text-destructive">Could not load alliances.</p>}
    {m && !m.enabled && <p className="mt-6 border border-border bg-panel p-6 text-center text-muted-foreground">Alliances are not open yet. They open for everyone at launch.</p>}
    {m && m.enabled && "no_airline" in m && <p className="mt-6 border border-border bg-panel p-6 text-center text-muted-foreground">Alliances are for airline owners. Create your airline first.</p>}
    {Ok(m) && <Open my={Ok(m)!} />}
  </AppShell>;
}

function Open({ my }: { my: NonNullable<ReturnType<typeof Ok>> }) {
  const qc = useQueryClient();
  const refresh = async () => { await qc.invalidateQueries({ queryKey: allianceMineKey }); await qc.invalidateQueries({ queryKey: ["alliance"] }); await qc.invalidateQueries({ queryKey: allianceDirectoryKey }); await qc.invalidateQueries({ queryKey: companyQuery.queryKey }); };
  return <div className="mt-6 space-y-6">
    {my.notice && <div className="flex flex-wrap items-center justify-between gap-3 border border-amber/40 bg-amber/5 p-3 text-sm">
      <span>{my.notice}</span>
      <Button size="sm" variant="outline" onClick={async () => { try { await markNoticeSeen(); await refresh(); } catch (e) { toast.error(errMsg(e)); } }}>Dismiss</Button>
    </div>}
    {my.alliance_id ? <AllianceView id={my.alliance_id} role={my.role!} onChanged={refresh} /> : <NoAlliance my={my} onChanged={refresh} />}
  </div>;
}

function NoAlliance({ my, onChanged }: { my: NonNullable<ReturnType<typeof Ok>>; onChanged: () => Promise<void> }) {
  const [name, setName] = useState(""); const [tag, setTag] = useState(""); const [busy, setBusy] = useState(false); const [view, setView] = useState<string | null>(null);
  const cd = cooldownLabel(my.cooldown_until);
  const formErr = name || tag ? validateAllianceForm(name, tag) : null;
  async function act(fn: () => Promise<unknown>, msg: string) {
    if (busy) return; setBusy(true);
    try { await fn(); toast.success(msg); await onChanged(); } catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); }
  }
  return <>
    {(my.invites?.length ?? 0) > 0 && <section>
      <h2 className="readout mb-2 text-xs uppercase text-amber">Invitations</h2>
      <div className="divide-y divide-border border-y border-border">
        {my.invites!.map(i => <div key={i.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
          <div><span className="readout text-primary">[{i.tag}]</span> <span className="font-semibold">{i.name}</span> <span className="text-xs text-muted-foreground">· {i.members} member{i.members === 1 ? "" : "s"}</span>
            {i.conflicts.length > 0 && <p className="mt-1 text-xs text-amber">You have a base at {i.conflicts.join(", ")}, where another member of this alliance already has one. Close or relocate it before joining.</p>}</div>
          <div className="flex gap-2">
            <Button size="sm" disabled={busy || i.conflicts.length > 0} onClick={() => act(() => respondToInvite(i.id, true), "Joined the alliance")}>Accept</Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => act(() => respondToInvite(i.id, false), "Invitation declined")}>Decline</Button>
          </div>
        </div>)}
      </div>
    </section>}
    <section className="max-w-xl border border-border bg-panel p-4">
      <h2 className="readout mb-2 text-xs uppercase text-amber">Found an alliance</h2>
      {cd ? <p className="text-sm text-muted-foreground">{cd}</p> : !my.eligible ? <p className="text-sm text-muted-foreground">New accounts need a few days of history and settled ACARS flights before they can found or join an alliance. This keeps alliances to real pilots.</p> : <>
        <div className="grid gap-3 sm:grid-cols-[1fr_120px]">
          <Input aria-label="Alliance name" placeholder="Alliance name" maxLength={32} value={name} onChange={e => setName(e.target.value)} />
          <Input aria-label="Alliance tag" placeholder="TAG" maxLength={4} value={tag} onChange={e => setTag(normalizeTag(e.target.value))} className="readout uppercase" />
        </div>
        {formErr && <p className="mt-2 text-xs text-amber">{formErr}</p>}
        <Button className="mt-3" disabled={busy || !name || !tag || !!formErr} onClick={() => act(() => createAlliance(name.trim(), tag), "Alliance founded")}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Found alliance"}</Button>
      </>}
    </section>
    <Directory onOpen={setView} />
    {view && <AllianceDialog id={view} onClose={() => setView(null)} />}
  </>;
}

function Directory({ onOpen }: { onOpen: (id: string) => void }) {
  const q = useInfiniteQuery(allianceDirectoryQuery);
  const rows = q.data?.pages.flatMap(p => p.rows) ?? [];
  const season = q.data?.pages[0]?.season;
  return <section>
    <h2 className="readout mb-2 text-xs uppercase text-amber">Alliance Cup{season ? ` · ${season}` : ""}</h2>
    <div className="overflow-x-auto border-y border-border">
      <table className="w-full min-w-[520px] text-left text-sm"><thead className="bg-panel text-muted-foreground"><tr><th className="p-3">Rank</th><th className="p-3">Alliance</th><th className="p-3 text-right">Members</th><th className="p-3 text-right">Points</th></tr></thead>
        <tbody>{rows.map(r => <tr key={r.id} tabIndex={0} onClick={() => onOpen(r.id)} onKeyDown={e => { if (e.key === "Enter") onOpen(r.id); }} className="cursor-pointer border-t border-border hover:bg-panel">
          <td className="readout p-3">{r.rank ?? "—"}</td><td className="p-3"><span className="readout text-primary">[{r.tag}]</span> <span className="font-semibold">{r.name}</span></td>
          <td className="readout p-3 text-right">{r.members}</td><td className="readout p-3 text-right">{fmtPoints(r.points)}</td></tr>)}</tbody></table>
      {!q.isLoading && rows.length === 0 && <p className="py-8 text-center text-muted-foreground">No alliances yet. Be the first to found one.</p>}
    </div>
    {q.hasNextPage && <Button className="mt-3" variant="outline" size="sm" disabled={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>Show more</Button>}
    <p className="mt-3 max-w-3xl text-xs leading-relaxed text-muted-foreground">The Alliance Cup counts the season's ACARS flight hours of each member while they belong to the alliance (smoother landings count a little more); the three best airlines of an alliance add up. Same anti-farming limits as the leagues. Rankings refresh about once an hour.</p>
  </section>;
}

function AllianceDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useQuery(allianceQuery(id));
  return <Dialog open onOpenChange={o => { if (!o) onClose(); }}><DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
    <DialogTitle>{q.data ? `[${q.data.tag}] ${q.data.name}` : "Alliance"}</DialogTitle><DialogDescription className="sr-only">Alliance details</DialogDescription>
    {q.isLoading ? <p className="py-6 text-center text-muted-foreground">Loading…</p> : <Detail a={q.data ?? null} />}
  </DialogContent></Dialog>;
}

function Detail({ a, role, onKick, onLead }: { a: AllianceDetail; role?: "LEAD" | "MEMBER"; onKick?: (m: AllianceMemberRow) => void; onLead?: (m: AllianceMemberRow) => void }) {
  const [dossier, setDossier] = useState<string | null>(null);
  if (!a) return <p className="py-6 text-center text-muted-foreground">This alliance no longer exists.</p>;
  return <div className="space-y-4">
    <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-sm">
      <span className="readout text-muted-foreground">Cup {a.cup.season_name ?? "—"}</span>
      <span className="readout">Rank {a.cup.rank ?? "—"}</span><span className="readout">Points {fmtPoints(a.cup.points)}</span>
      <span className="text-xs text-muted-foreground">{a.cup.members_counted ?? 0} airline(s) counted</span>
    </div>
    <div className="overflow-x-auto border-y border-border">
      <table className="w-full min-w-[560px] text-left text-sm"><thead className="bg-panel text-muted-foreground"><tr><th className="p-3">Airline</th><th className="p-3">Role</th><th className="p-3">Home base</th><th className="p-3 text-right">Flights</th><th className="p-3 text-right">Points</th>{role === "LEAD" && <th className="p-3" />}</tr></thead>
        <tbody>{a.members.map(m => <tr key={m.icao_code} className="border-t border-border">
          <td className="p-3"><button className="text-left hover:text-primary" onClick={() => setDossier(m.icao_code)}><span className="font-semibold">{m.name}</span> <span className="readout text-xs text-primary">{m.icao_code}</span></button></td>
          <td className="p-3 text-xs">{roleLabel(m.role)}</td><td className="readout p-3">{m.home_base_icao}</td>
          <td className="readout p-3 text-right">{m.flights}{!m.counted && <span title="Needs more flights this season to count" className="ml-1 text-muted-foreground">*</span>}</td><td className="readout p-3 text-right">{fmtPoints(m.points)}</td>
          {role === "LEAD" && <td className="p-3 text-right">{m.role !== "LEAD" && m.company_id && <span className="flex justify-end gap-2"><Button size="sm" variant="outline" onClick={() => onLead?.(m)}>Make lead</Button><Button size="sm" variant="outline" onClick={() => onKick?.(m)}>Remove</Button></span>}</td>}
        </tr>)}</tbody></table>
    </div>
    <p className="text-xs text-muted-foreground">* needs at least five ACARS flights in the season (while a member) to count towards the Cup.</p>
    {a.trophies.length > 0 && <div><h3 className="readout mb-1 flex items-center gap-1 text-xs uppercase text-amber"><Trophy className="h-3.5 w-3.5" />Trophies</h3>
      <div className="flex flex-wrap gap-2">{a.trophies.map((t, i) => <span key={i} className="readout border border-amber/40 px-2 py-0.5 text-xs">{t.season_name} · {t.place === 1 ? "1st" : t.place === 2 ? "2nd" : "3rd"}</span>)}</div></div>}
    <CompanyDossier icao={dossier} open={!!dossier} onOpenChange={o => { if (!o) setDossier(null); }} />
  </div>;
}

function AllianceView({ id, role, onChanged }: { id: string; role: "LEAD" | "MEMBER"; onChanged: () => Promise<void> }) {
  const q = useQuery(allianceQuery(id));
  const qc = useQueryClient();
  const [icao, setIcao] = useState(""); const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<Confirm | null>(null); const [typed, setTyped] = useState(""); const [reason, setReason] = useState("");
  async function act(fn: () => Promise<unknown>, msg: string) {
    if (busy) return; setBusy(true);
    try { await fn(); toast.success(msg); setConfirm(null); setTyped(""); setReason(""); await qc.invalidateQueries({ queryKey: allianceKey(id) }); await onChanged(); } catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); }
  }
  const a = q.data;
  const needsTyped = confirm?.kind === "disband" ? a?.name ?? "" : null;
  return <div className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="flex items-center gap-2 text-xl font-semibold"><Shield className="h-5 w-5 text-primary" />{a ? <><span className="readout text-primary">[{a.tag}]</span> {a.name}</> : "Your alliance"}</h2>
      <div className="flex gap-2">
        <Button size="sm" variant="outline" onClick={() => setConfirm({ kind: "leave" })}>Leave</Button>
        {role === "LEAD" && <Button size="sm" variant="outline" onClick={() => setConfirm({ kind: "disband" })}>Dissolve</Button>}
      </div>
    </div>
    {q.isLoading ? <p className="py-6 text-center text-muted-foreground">Loading…</p> : <Detail a={a ?? null} role={role} onKick={m => setConfirm({ kind: "kick", member: m })} onLead={m => setConfirm({ kind: "lead", member: m })} />}
    {role === "LEAD" && <div className="max-w-xl border border-border bg-panel p-3">
      <h3 className="readout mb-2 text-xs uppercase text-amber">Invite an airline</h3>
      <div className="flex gap-2"><Input aria-label="Airline ICAO code" placeholder="Airline code, e.g. SKY" maxLength={4} value={icao} onChange={e => setIcao(e.target.value.toUpperCase())} className="readout uppercase" />
        <Button disabled={busy || icao.length < 2} onClick={() => act(() => inviteByIcao(icao), "Invitation sent").then(() => setIcao(""))}>Invite</Button></div>
      <p className="mt-2 text-xs text-muted-foreground">An airline with a base at the same airport as one of your members cannot join until it closes or relocates that base.</p>
    </div>}
    <AllianceCrew />
    <Dialog open={!!confirm} onOpenChange={o => { if (!o) { setConfirm(null); setTyped(""); setReason(""); } }}>
      <DialogContent className="max-w-md">
        <DialogTitle>{confirm?.kind === "leave" ? "Leave the alliance?" : confirm?.kind === "disband" ? "Dissolve the alliance?" : confirm?.kind === "kick" ? `Remove ${confirm.member.name}?` : confirm?.kind === "lead" ? `Hand the lead to ${confirm.member.name}?` : ""}</DialogTitle>
        <DialogDescription>{confirm?.kind === "leave" ? "You can found or join another alliance after a 14-day cooldown." : confirm?.kind === "disband" ? "Every member is released at once. The name stays reserved for 30 days and you can found another alliance after 14 days. Past trophies stay in the history." : confirm?.kind === "kick" ? "They can join another alliance right away, but cannot rejoin this one for 30 days. They see your reason." : "You become a regular member."}</DialogDescription>
        {confirm?.kind === "kick" && <Input aria-label="Reason" placeholder="Reason (shown to them)" maxLength={200} value={reason} onChange={e => setReason(e.target.value)} />}
        {needsTyped && <Input aria-label="Type the alliance name" placeholder={`Type “${needsTyped}” to confirm`} value={typed} onChange={e => setTyped(e.target.value)} />}
        <div className="flex justify-end gap-2"><Button variant="outline" onClick={() => setConfirm(null)}>Cancel</Button>
          <Button disabled={busy || (!!needsTyped && typed.trim().toLowerCase() !== needsTyped.toLowerCase())} onClick={() => {
            if (!confirm) return;
            if (confirm.kind === "leave") void act(() => leaveAlliance(), "You left the alliance");
            else if (confirm.kind === "disband") void act(() => disbandAlliance(typed), "Alliance dissolved");
            else if (confirm.kind === "kick") void act(() => kickMember(confirm.member.company_id!, reason), "Airline removed");
            else void act(() => transferLead(confirm.member.company_id!), "Lead handed over");
          }}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Confirm"}</Button></div>
      </DialogContent>
    </Dialog>
  </div>;
}
