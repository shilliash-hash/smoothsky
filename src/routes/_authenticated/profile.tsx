import { createFileRoute, Link } from "@tanstack/react-router";
import { VacationPanel } from "@/components/vacation/VacationPanel";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { BadgeCheck, Briefcase, Lock, Plane, UserRound, PieChart, Warehouse } from "lucide-react";
import { AppShell } from "@/components/game/AppShell";
import { AcarsConnection } from "@/components/game/AcarsConnection";
import { FreelancerCard } from "@/components/game/FreelancerCard";
import { CloseAirline } from "@/components/game/CloseAirline";
import { freelancerQuery, isFreelancer } from "@/lib/freelancer";
import { OwnerPrivateHangar, PrivateAircraftCard } from "@/components/game/PrivateHangar";
import { privateHangarQuery } from "@/lib/private-hangar";
import { PilotCareerCard } from "@/components/game/PilotCareerCard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { PilotApplicationsPanel } from "@/components/game/PilotApplicationsPanel";
import { PrivacyPanel } from "@/components/legal/PrivacyPanel";
import { supabase } from "@/integrations/supabase/client";
import { companyQuery, economyQuery } from "@/lib/game";
import { HIRING_MODES, RECRUITMENT_TEXT_MAX, recruitmentSettings, type HiringMode } from "@/lib/recruitment-rules";
import { HIRING_MODE_META, STATUS_META, applyState, type HiringCompany, type PilotContractMode } from "@/lib/recruitment";
import { formatCr } from "@/lib/rules";
import { applyToAirline, buyPersonalAircraft, getPilotOps, getStakeMarket, stakeAction, buyTypeRating, getCareer, getHiringCompanies, getPilotProfile, leaveFreelance, markRecruitmentSeen, rosterAction, setCompanyHiring, simbriefUsernameSchema, withdrawApplication } from "@/lib/pilot.functions";

export const Route = createFileRoute("/_authenticated/profile")({
  head: () => ({ meta: [
    { title: "Pilot profile — SmoothSky" },
    { name: "description", content: "Manage your SmoothSky career, ACARS key, SimBrief ID, type ratings and contracts." },
    { property: "og:title", content: "Pilot profile — SmoothSky" },
    { property: "og:description", content: "Career, ACARS connection, licences and roster contracts in SmoothSky." },
    { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary_large_image" },
  ] }),
  component: Profile,
});

const ratingGroups = [
  { id: "T3_4", label: "Tier 4", tiers: [4], hint: "BizJets Family (Traveling with class)" },
  { id: "T5", label: "Tier 5", tiers: [5], hint: "Regional Jets, Turboprop Commuters i.e.: Fokker 70,ATRs,Dash8" },
  { id: "T6_7", label: "Tier 6–7", tiers: [6, 7], hint: "Airliners (Regional/Long Haul)" },
] as const;

function Profile() {
  const qc = useQueryClient();
  const { data: company } = useQuery(companyQuery);
  const { data: economy } = useQuery(economyQuery);
  const commissions = recruitmentSettings(economy?.["recruitment_commissions"]);
  const career = useServerFn(getCareer);
  const { data: c, refetch } = useQuery({ queryKey: ["career"], queryFn: () => career() });
  const loadPilot = useServerFn(getPilotProfile);
  const { data: pilot } = useQuery({ queryKey: ["pilot-profile"], queryFn: () => loadPilot() });
  const hiringFn = useServerFn(getHiringCompanies);
  const { data: hiring = [] } = useQuery({ queryKey: ["hiring"], queryFn: () => hiringFn(), enabled: c?.career_role === "PILOT_ONLY", staleTime: 5 * 60_000 });
  const buy = useServerFn(buyTypeRating);
  const roster = useServerFn(rosterAction);
  const saveHiring = useServerFn(setCompanyHiring);
  const [simbrief, setSimbrief] = useState("");
  const [buyingRating, setBuyingRating] = useState<string | null>(null);
  const [h, setH] = useState<{ mode: HiringMode; roster: number; freelance: number }>({ mode: "approval", roster: 40, freelance: 25 });
  const seen = useServerFn(markRecruitmentSeen);
  const unseen = Number(c?.recruit_unseen ?? 0);
  // CR-58: opening /profile shows the decisions, so the dot clears once per visit (one tiny RPC, only when there is something).
  useEffect(() => { if (unseen > 0) void seen().then(() => qc.invalidateQueries({ queryKey: ["pilot-profile"] })).catch(() => undefined); }, [unseen]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setSimbrief(pilot?.simbriefUsername ?? ""); }, [pilot?.simbriefUsername]);
  useEffect(() => { if (company) setH({ mode: ((company as { hiring_mode?: HiringMode }).hiring_mode ?? (company.is_hiring ? "approval" : "closed")), roster: Number(company.roster_commission_pct), freelance: Number(company.freelance_commission_pct) }); }, [company]);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try { await fn(); toast.success(ok); await Promise.all([refetch(), qc.invalidateQueries({ queryKey: ["company"] }), qc.invalidateQueries({ queryKey: ["hiring"] })]); }
    catch (e) { toast.error(e instanceof Error ? e.message : "Action failed"); }
  };
  const saveSimbrief = async () => {
    const parsed = simbriefUsernameSchema.safeParse(simbrief);
    if (!parsed.success) { toast.error(parsed.error.issues[0]?.message ?? "Invalid SimBrief ID"); return; }
    const { data: u } = await supabase.auth.getUser();
    const { error } = await supabase.from("profiles").update({ simbrief_username: parsed.data }).eq("id", u.user!.id);
    if (error) { toast.error(error.message); return; }
    await qc.invalidateQueries({ queryKey: ["pilot-profile"] });
    toast.success("SimBrief ID saved");
  };
  // CR-59 D5: one RPC on toggle, then the cached pilot-profile row is refreshed once (no polling).
  const [savingFeed, setSavingFeed] = useState(false);
  const saveDiscordFeed = async (show: boolean) => {
    setSavingFeed(true);
    const { error } = await supabase.rpc("set_discord_feed_opt_out", { p_opt_out: !show });
    setSavingFeed(false);
    if (error) { toast.error(error.message); return; }
    await qc.invalidateQueries({ queryKey: ["pilot-profile"] });
    toast.success(show ? "Your callsign can appear in the Discord feed" : "Your callsign is hidden from the Discord feed");
  };

  const freelancer = isFreelancer(company);
  // CR-97: also tells an existing pilot whether the freelancer start is open to them. CR-115: and an owner whether closing is.
  const { data: freelance } = useQuery({ ...freelancerQuery, enabled: freelancer || c?.career_role === "PILOT_ONLY" || c?.career_role === "ENTREPRENEUR" });
  const role = c?.career_role ?? (company ? "ENTREPRENEUR" : null);
  const trainingCompany = c?.training_company;
  const trainingBalance = Number(trainingCompany?.balance ?? c?.balance ?? 0);
  const purchaseRating = async (group: "T3_4" | "T5" | "T6_7", label: string) => {
    if (buyingRating) return;
    setBuyingRating(group);
    try {
      await buy({ data: { group } });
      await qc.invalidateQueries();
      toast.success(`${label} licence purchased`);
    } catch (e) { toast.error(e instanceof Error ? e.message : "Purchase failed"); }
    finally { setBuyingRating(null); }
  };
  return <AppShell company={company ?? null}>
    <p className="readout flex items-center gap-2 text-xs uppercase text-amber"><UserRound className="h-4 w-4" /> Crew room</p>
    <h1 className="mt-2 text-3xl font-semibold">Pilot profile</h1>
    {role === "ENTREPRENEUR" && company && <div className="mt-6"><VacationPanel /></div>}
    {freelancer && <><FreelancerCard /><div className="mt-6"><VacationPanel freelancer minDays={freelance?.freeze_min_days ?? 3} nextAt={freelance?.active ? freelance.next_freeze_at : null} /></div></>}

    <div className="mt-6 grid gap-6 lg:grid-cols-3">
      <div className="instrument p-5">
        <p className="text-xs uppercase text-muted-foreground">Career</p>
        <p className="mt-2 text-xl font-semibold">{role === "ENTREPRENEUR" ? "Airline owner" : freelancer ? "Freelancer" : role === "PILOT_ONLY" ? "Pilot only" : "Not chosen"}</p>
        <p className="mt-1 text-sm text-muted-foreground">{company ? `${company.name} · ${company.icao_code}` : c?.callsign ? `${c.callsign} · based at ${c.pilot_home_icao}` : "Choose your career path to start."}</p>
        <p className="mt-4 text-xs uppercase text-muted-foreground">Pilot wallet</p>
        <p className="readout text-2xl">{formatCr(Number(c?.balance ?? 0))}</p>
        {role !== "ENTREPRENEUR" && !freelancer && <Button asChild className="mt-4 w-full" variant={c && !role ? "default" : "outline"}><Link to="/onboarding">{role === "PILOT_ONLY" ? (freelance?.can_start ? "Start as a freelancer or found an airline" : "Upgrade: found your own airline") : "Choose career"}</Link></Button>}
      </div>
      <div className="lg:col-span-2"><AcarsConnection highlightDownload={!!role} /></div>
    </div>

    <div className="mt-6"><PilotCareerCard /></div>

    <div className="mt-6 grid gap-6 lg:grid-cols-2">
      <div className="instrument p-5">
        <p className="text-xs uppercase text-muted-foreground">SimBrief</p>
        <Label htmlFor="sb" className="mt-3 block">Username or pilot ID</Label>
        <div className="mt-2 flex gap-2"><Input id="sb" value={simbrief} onChange={e => setSimbrief(e.target.value)} placeholder="e.g. smoothpilot or 123456" /><Button onClick={saveSimbrief}>Save</Button></div>
        <p className="mt-2 text-xs text-muted-foreground">Used to prefill Dispatch from your latest OFP.</p>
        <div className="mt-5 border-t border-border pt-4">
          <p className="text-xs uppercase text-muted-foreground">Discord feed</p>
          <div className="mt-3 flex items-center justify-between gap-4">
            <Label htmlFor="discord-feed" className="text-sm font-normal">Show my callsign in landing records and digests</Label>
            <Switch id="discord-feed" checked={pilot ? !pilot.discordFeedOptOut : true} disabled={!pilot || savingFeed} onCheckedChange={v => void saveDiscordFeed(v)} />
          </div>
          <p className="mt-2 text-xs text-muted-foreground">When off, posts name only your airline (or “a SmoothSky pilot”). Applies to posts still waiting to be sent.</p>
        </div>
      </div>
      <div className="instrument p-5">
        <p className="flex items-center gap-2 text-xs uppercase text-muted-foreground"><BadgeCheck className="h-4 w-4" /> Type ratings</p>
        <p className="mt-2 text-sm">Tier 1–3 included · PC-12 and King Air unlocked.</p>
        <p className="mt-2 text-xs text-muted-foreground">{trainingCompany ? `Training paid by ${trainingCompany.name} · Company funds: ${formatCr(trainingBalance)}` : `Training paid from pilot wallet · Available: ${formatCr(trainingBalance)}`}</p>
        <ul className="mt-3 space-y-2">{ratingGroups.map(g => { const held = g.tiers.every(t => c?.type_ratings?.includes(t)); const price = Number(c?.prices?.[g.id] ?? 0); return (
          <li key={g.id} className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-2">
            <div><span className="readout text-primary">{g.label}</span><div className="text-xs text-muted-foreground">{g.hint}</div></div>
            {held ? <span className="readout text-xs text-primary">HELD</span> : <Button size="sm" variant="outline" aria-label={`Buy ${g.label} licence`} title={trainingBalance < price ? "Insufficient funds" : trainingCompany ? "Pay from company funds" : "Pay from pilot wallet"} disabled={!c || price <= 0 || trainingBalance < price || buyingRating !== null} onClick={() => void purchaseRating(g.id, g.label)}>{buyingRating === g.id ? "Purchasing…" : formatCr(price)}</Button>}
          </li>); })}</ul>
      </div>
    </div>

    {role === "ENTREPRENEUR" && company && <div className="instrument mt-6 p-5">
      <p className="flex items-center gap-2 text-xs uppercase text-muted-foreground"><Briefcase className="h-4 w-4" /> Recruitment</p>
      <div className="mt-3 grid gap-4 sm:grid-cols-3 sm:items-end">
        <div role="radiogroup" aria-label="Recruitment mode">
          <Label>Recruitment mode</Label>
          <div className="mt-2 flex flex-wrap gap-1">{HIRING_MODES.map(m => <Button key={m} type="button" size="sm" role="radio" aria-checked={h.mode === m} variant={h.mode === m ? "default" : "outline"} title={HIRING_MODE_META[m].hint} onClick={() => setH({ ...h, mode: m })}>{HIRING_MODE_META[m].label}</Button>)}</div>
        </div>
        <div><Label htmlFor="rc">Roster commission ({commissions.roster.min}–{commissions.roster.max}% of net)</Label><Input id="rc" type="number" min={commissions.roster.min} max={commissions.roster.max} step={0.1} value={h.roster} onChange={e => setH({ ...h, roster: Number(e.target.value) })} /></div>
        <div><Label htmlFor="fc">Freelance commission ({commissions.freelance.min}–{commissions.freelance.max}% of net)</Label><Input id="fc" type="number" min={commissions.freelance.min} max={commissions.freelance.max} step={0.1} value={h.freelance} onChange={e => setH({ ...h, freelance: Number(e.target.value) })} /></div>
      </div>
      <p className="mt-3 text-xs text-muted-foreground">{HIRING_MODE_META[h.mode].hint}</p>
      <Button className="mt-4" onClick={() => run(() => saveHiring({ data: h }), "Recruitment settings saved")}>Save recruitment</Button>
    </div>}
    {role === "ENTREPRENEUR" && company && <PilotApplicationsPanel pending={Number((company as { recruit_pending?: number }).recruit_pending ?? 0)} alerts={Number((company as { pilot_alerts?: number }).pilot_alerts ?? 0)} />}

    {role === "PILOT_ONLY" && c && <PilotRecruitment career={c} hiring={hiring} onChanged={async () => { await Promise.all([refetch(), qc.invalidateQueries({ queryKey: ["hiring"] }), qc.invalidateQueries({ queryKey: ["pilot-ops"] })]); }} />}

    <StakesAndHangar role={role} companyOffer={company && !freelancer ? Number(company.stake_offer_pct ?? 0) : null} />

    {role === "ENTREPRENEUR" && company && !freelancer && freelance?.exit_enabled && <CloseAirline />}

    {/* CR-86: GDPR export + account deletion (docs/sql/0182). Reuses the cached legal_status read. */}
    <PrivacyPanel />
  </AppShell>;
}

function StakesAndHangar({ role, companyOffer }: { role: string | null; companyOffer: number | null }) {
  const qc = useQueryClient();
  const loadOps = useServerFn(getPilotOps);
  const loadMarket = useServerFn(getStakeMarket);
  const stake = useServerFn(stakeAction);
  const buyPlane = useServerFn(buyPersonalAircraft);
  const { data: ops, refetch } = useQuery({ queryKey: ["pilot-ops"], queryFn: () => loadOps(), staleTime: 5 * 60_000, refetchInterval: false });
  const { data: hangar } = useQuery(privateHangarQuery); // CR-99
  const ownerHangar = hangar?.enabled && hangar.owner ? hangar : null;
  const { data: economy } = useQuery(economyQuery);
  // 0201: stake trading switch; holders still see and sell what they already own.
  const stakesOn = !!economy && economy["stake_trading_enabled"] !== false;
  const { data: market = [], refetch: refetchMarket } = useQuery({ queryKey: ["stake-market"], queryFn: () => loadMarket(), enabled: stakesOn, staleTime: 5 * 60_000, refetchInterval: false });
  const [pct, setPct] = useState<Record<string, number>>({});
  const [offer, setOffer] = useState(companyOffer ?? 0);
  const [plane, setPlane] = useState({ type: "", registration: "" });
  useEffect(() => { if (companyOffer !== null) setOffer(companyOffer); }, [companyOffer]);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try { await fn(); toast.success(ok); await Promise.all([refetch(), refetchMarket(), qc.invalidateQueries({ queryKey: ["career"] }), qc.invalidateQueries({ queryKey: ["company"] })]); }
    catch (e) { toast.error(e instanceof Error ? e.message : "Action failed"); }
  };
  const balance = Number(ops?.balance ?? 0);
  return <div className="mt-6 grid gap-6 lg:grid-cols-2">
    {(stakesOn || (ops?.stakes.length ?? 0) > 0) && <div className="instrument p-5">
      <p className="flex items-center gap-2 text-xs uppercase text-muted-foreground"><PieChart className="h-4 w-4" /> Airline stakes</p>
      {stakesOn && role === "ENTREPRENEUR" && companyOffer !== null && <div className="mt-3">
        <Label htmlFor="so">Stake offered to pilots (0–30% of your airline)</Label>
        <div className="mt-2 flex gap-2"><Input id="so" type="number" min={0} max={30} step={1} value={offer} onChange={e => setOffer(Number(e.target.value))} />
          <Button onClick={() => run(() => stake({ data: { action: "offer", pct: offer } }), "Stake offer saved")}>Save</Button></div>
        <p className="mt-2 text-xs text-muted-foreground">Stakes are priced from net worth. Each week stakeholders receive their share of 50% of operating profit (adjustable by admins).</p>
      </div>}
      {ops && ops.stakes.length > 0 && <>
        <p className="mt-4 text-xs uppercase text-muted-foreground">Your stakes · dividends received {formatCr(Number(ops.dividends_total))}</p>
        <ul className="mt-2 divide-y divide-border">{ops.stakes.map(s => { const locked = new Date(s.locked_until).getTime() > Date.now(); return <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm">
          <div><span className="font-semibold">{s.company_name}</span> <span className="readout text-primary">{s.icao_code}</span> · {s.pct}%
            <div className="text-xs text-muted-foreground">Paid {formatCr(Number(s.price_paid))} · now {formatCr(Number(s.current_value))} · next dividend {new Date(s.next_dividend_at).toISOString().slice(0, 10)}</div></div>
          <Button size="sm" variant="outline" disabled={locked} title={locked ? `Locked until ${new Date(s.locked_until).toISOString().slice(0, 16).replace("T", " ")} UTC` : undefined}
            onClick={() => confirm(`Sell back for about ${formatCr(Number(s.current_value))}?`) && run(() => stake({ data: { action: "sell", stakeId: s.id } }), "Stake sold")}>{locked ? <><Lock className="h-3 w-3" /> Locked</> : "Sell"}</Button>
        </li>; })}</ul>
      </>}
      {stakesOn && <>
      <p className="mt-4 text-xs uppercase text-muted-foreground">Stakes on offer</p>
      {ownerHangar && <p className="mt-2 text-xs text-muted-foreground">Airline owners cannot buy stakes: the private account pays only for a private aircraft.</p>}
      {market.length === 0 && <p className="mt-2 text-sm text-muted-foreground">No airline is offering stakes right now.</p>}
      <ul className="mt-2 divide-y divide-border">{market.map(m => { const avail = Number(m.offered_pct) - Number(m.sold_pct); const want = pct[m.company_id] ?? 1; const price = want * Number(m.price_per_pct); return <li key={m.company_id} className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm">
        <div><span className="font-semibold">{m.name}</span> <span className="readout text-primary">{m.icao_code}</span>
          <div className="text-xs text-muted-foreground">Net worth {formatCr(Number(m.net_worth))} · {avail}% available · {formatCr(Number(m.price_per_pct))} per 1%</div></div>
        {avail > 0 && !ownerHangar && <div className="flex items-center gap-2"><Input className="w-20" type="number" min={0.5} max={avail} step={0.5} value={want} onChange={e => setPct({ ...pct, [m.company_id]: Number(e.target.value) })} />
          <Button size="sm" disabled={want <= 0 || want > avail || price > balance} onClick={() => run(() => stake({ data: { action: "buy", companyId: m.company_id, pct: want } }), `Bought ${want}% of ${m.name}`)}>{formatCr(price)}</Button></div>}
      </li>; })}</ul>
      <p className="mt-2 text-xs text-muted-foreground">Bought stakes cannot be sold back for 7 days.</p>
      </>}
    </div>}
    <div className="instrument p-5">
      <p className="flex items-center gap-2 text-xs uppercase text-muted-foreground"><Warehouse className="h-4 w-4" /> Personal hangar</p>
      {ownerHangar ? <OwnerPrivateHangar hangar={ownerHangar} ops={ops} />
      : hangar?.enabled && hangar.aircraft ? <PrivateAircraftCard aircraft={hangar.aircraft} wallet={Number(hangar.wallet)} />
      : role !== "PILOT_ONLY" && !ops?.has_personal ? <p className="mt-3 text-sm text-muted-foreground">Available to Pilot Only careers. Airline owners buy aircraft in the Aircraft market.</p>
      : ops?.has_personal ? <p className="mt-3 text-sm">You own a personal aircraft. Fly it from <Link to="/crew" className="text-primary underline">Crew ops</Link> — you pay all costs and keep all revenue.</p>
      : <>
        <p className="mt-2 text-sm">Buy one Tier 1–3 aircraft and fly it on your own account: 100% of costs and 100% of profit go to your wallet.</p>
        <select className="mt-3 w-full rounded-sm border border-border bg-background px-2 py-2 text-sm" value={plane.type} onChange={e => setPlane({ ...plane, type: e.target.value })}>
          <option value="">Choose aircraft…</option>
          {ops?.personal_types.map(t => <option key={t.id} value={t.id} disabled={!ops.type_ratings.includes(t.tier)}>{t.model} · T{t.tier} · {t.pax} pax · {formatCr(Number(t.purchase_price))}{ops.type_ratings.includes(t.tier) ? "" : " (rating required)"}</option>)}
        </select>
        <Input className="mt-2" placeholder="Registration (optional, assigned if empty)" value={plane.registration} onChange={e => setPlane({ ...plane, registration: e.target.value.toUpperCase() })} />
        {(() => { const t = ops?.personal_types.find(x => x.id === plane.type); return <Button className="mt-3 w-full" disabled={!t || Number(t.purchase_price) > balance}
          onClick={() => run(() => buyPlane({ data: { type: plane.type, registration: plane.registration || undefined } }), "Personal aircraft purchased")}>{t ? `Buy for ${formatCr(Number(t.purchase_price))}` : "Buy aircraft"}</Button>; })()}
        <p className="mt-2 text-xs text-muted-foreground">Wallet: {formatCr(balance)}. Earn SC with roster or freelance flights first.</p>
      </>}
    </div>
  </div>;
}

type CareerData = Awaited<ReturnType<typeof getCareer>>;
const fmtDay = (v: string | null | undefined) => (v ? new Date(v).toISOString().slice(0, 10) : "—");

/** CR-58: contracts, freelance access, application status (from my_pilot_profile) and the airline list with Apply. */
function PilotRecruitment({ career: c, hiring, onChanged }: { career: CareerData; hiring: HiringCompany[]; onChanged: () => Promise<void> }) {
  const roster = useServerFn(rosterAction);
  const apply = useServerFn(applyToAirline);
  const withdraw = useServerFn(withdrawApplication);
  const leave = useServerFn(leaveFreelance);
  const [form, setForm] = useState<{ companyId: string; mode: PilotContractMode; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    if (busy) return;
    setBusy(true);
    try { await fn(); toast.success(ok); setForm(null); await onChanged(); }
    catch (e) { toast.error(e instanceof Error ? e.message : "Action failed"); }
    finally { setBusy(false); }
  };
  const apps = c.applications ?? [];
  const freelance = c.freelance ?? [];
  const dismissals = c.dismissals ?? [];
  const hasRoster = !!c.roster;
  return <div className="instrument mt-6 p-5">
    <p className="flex items-center gap-2 text-xs uppercase text-muted-foreground"><Plane className="h-4 w-4" /> Contracts & applications</p>
    {c.roster ? <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
      <p>Roster pilot at <span className="font-semibold">{c.roster.name}</span> <span className="readout text-primary">{c.roster.icao_code}</span> · {c.roster.commission_pct}% commission</p>
      <Button variant="outline" disabled={busy} onClick={() => confirm("End your contract?") && run(() => roster({ data: { action: "leave" } }), "Contract ended")}>End contract</Button>
    </div> : <p className="mt-2 text-sm text-muted-foreground">One Roster contract at a time. Without one you can fly Freelance for every airline that accepted you (or that is open).</p>}

    {freelance.length > 0 && <ul className="mt-3 divide-y divide-border">{freelance.map(f => <li key={f.company_id} className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm">
      <span>Freelance at <span className="font-semibold">{f.name}</span> <span className="readout text-primary">{f.icao_code}</span> · {f.commission_pct}% · since {fmtDay(f.since)}{hasRoster ? " · paused while on Roster" : ""}</span>
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => confirm(`Stop flying freelance for ${f.name}?`) && run(() => leave({ data: { companyId: f.company_id } }), "Freelance access ended")}>Leave</Button>
    </li>)}</ul>}

    {dismissals.map(d => <p key={`${d.icao_code}-${d.at}`} role="status" className="mt-3 rounded-sm border border-destructive/40 px-2 py-1 text-xs text-destructive">
      {d.company_name} ({d.icao_code}) ended your {d.mode === "ROSTER" ? "Roster contract" : d.mode === "FREELANCE" ? "Freelance access" : "applications"} on {fmtDay(d.at)}{d.reason ? `: “${d.reason}”` : "."}
    </p>)}

    {apps.length > 0 && <>
      <p className="mt-4 text-xs uppercase text-muted-foreground">Your applications</p>
      <ul className="mt-1 divide-y divide-border">{apps.map(a => <li key={a.id} className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm">
        <div>
          <span className="font-semibold">{a.company_name}</span> <span className="readout text-primary">{a.icao_code}</span> · {a.mode === "ROSTER" ? "Roster" : "Freelance"} · <span className={`readout ${STATUS_META[a.status].className}`}>{STATUS_META[a.status].label}</span>
          <div className="text-xs text-muted-foreground">Sent {fmtDay(a.created_at)}{a.decided_at ? ` · answered ${fmtDay(a.decided_at)}` : a.status === "PENDING" ? " · expires after 14 days" : ""}</div>
          {a.owner_reply && <p className="mt-1 whitespace-pre-wrap break-words text-xs">Airline: “{a.owner_reply}”</p>}
        </div>
        {a.status === "PENDING" && <Button size="sm" variant="ghost" disabled={busy} onClick={() => run(() => withdraw({ data: { id: a.id } }), "Application withdrawn")}>Withdraw</Button>}
      </li>)}</ul>
    </>}

    <p className="mt-4 text-xs uppercase text-muted-foreground">Airlines recruiting</p>
    <ul className="mt-1 divide-y divide-border">{hiring.map(co => { const st = applyState(co, hasRoster); const open = form?.companyId === co.company_id; return <li key={co.company_id} className="space-y-2 py-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><span className="font-semibold">{co.name}</span> <span className="readout text-primary">{co.icao_code}</span> <span className="readout text-[11px] text-muted-foreground">{HIRING_MODE_META[co.hiring_mode]?.label ?? co.hiring_mode}</span>
          <div className="text-xs text-muted-foreground">{co.home_base_icao} · {co.fleet_count} aircraft · roster {co.roster_commission_pct}% · freelance {co.freelance_commission_pct}%</div></div>
        {st === "freelancing" && <span className="readout text-xs text-primary">FLYING FREELANCE</span>}
        {st === "pending" && <span className="readout text-xs text-amber">PENDING</span>}
        {st === "roster_only_elsewhere" && <span className="text-xs text-muted-foreground">End your contract to apply</span>}
        {(st === "can_apply" || st === "open") && !open && <Button size="sm" disabled={busy} onClick={() => setForm({ companyId: co.company_id, mode: st === "open" ? "ROSTER" : "FREELANCE", message: "" })}>{st === "open" ? "Join" : "Apply"}</Button>}
      </div>
      {open && form && <div className="space-y-2 rounded-sm border border-border p-2">
        <div role="radiogroup" aria-label="Contract type" className="flex flex-wrap gap-1">
          {(["FREELANCE", "ROSTER"] as const).filter(m => !(st === "open" && m === "FREELANCE")).map(m => <Button key={m} type="button" size="sm" role="radio" aria-checked={form.mode === m} variant={form.mode === m ? "default" : "outline"} onClick={() => setForm({ ...form, mode: m })}>
            {m === "ROSTER" ? `Roster · ${co.roster_commission_pct}%` : `Freelance · ${co.freelance_commission_pct}%`}</Button>)}
        </div>
        {st === "open" && <p className="text-xs text-muted-foreground">This airline is open: you can already fly its aircraft as a freelancer from Crew ops. Joining signs a Roster contract at once.</p>}
        {st !== "open" && <Textarea aria-label="Message to the airline" placeholder="Short message to the owner (optional): your experience, aircraft, schedule" maxLength={RECRUITMENT_TEXT_MAX} rows={2} value={form.message} onChange={e => setForm({ ...form, message: e.target.value })} />}
        <div className="flex gap-2">
          <Button size="sm" disabled={busy} onClick={() => run(() => apply({ data: { companyId: co.company_id, mode: form.mode, message: form.message.trim() || undefined } }), st === "open" ? `Signed with ${co.name}` : `Application sent to ${co.name}`)}>{st === "open" ? "Sign contract" : "Send application"}</Button>
          <Button size="sm" variant="ghost" onClick={() => setForm(null)}>Cancel</Button>
        </div>
      </div>}
    </li>; })}</ul>
    {hiring.length === 0 && <p className="mt-2 text-sm text-muted-foreground">No airlines are recruiting right now.</p>}
    <p className="mt-3 text-[11px] text-muted-foreground">Up to 3 pending applications. Owners see your career card (hours, landing grades, recent flights). After a rejection you can apply to the same airline again in 7 days.</p>
  </div>;
}
