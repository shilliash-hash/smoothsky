import { displayTerminology } from "@/lib/display-terminology";
import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { companyQuery, fleetQuery, ledgerQuery, operationalBoardQuery } from "@/lib/game";
import { economyQuery } from "@/lib/game";
import { formatCr } from "@/lib/rules";
import { Button } from "@/components/ui/button";
import { AirlinePanel } from "@/components/game/AirlinePanel";
import { AppShell } from "@/components/game/AppShell";
import { useMemo, useState } from "react";
import { fleetOverviewQuery, companyResultsQuery } from "@/lib/fleet";
import { FleetCarousel } from "@/components/game/FleetCarousel";
import { CompanyResults } from "@/components/game/CompanyResults";
import { AircraftDetails } from "@/components/game/AircraftDetails";
import { basesQuery } from "@/lib/bases";
import { baseAction } from "@/lib/bases.functions";
import { useServerFn } from "@tanstack/react-start";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { OperationalFlightsBoard } from "@/components/game/OperationalFlightsBoard";
import { HomeBasePanel } from "@/components/game/HomeBasePanel";
import { DashboardAtmosphere } from "@/components/game/DashboardAtmosphere";
import { DashboardFlightSync } from "@/components/game/DashboardFlightSync";
import { CrisisHeadlines } from "@/components/game/CrisisHeadlines";
import { UtcClock } from "@/components/game/UtcClock";
import { CommunityBoard } from "@/components/game/CommunityBoard";
import { AcarsPrinter } from "@/components/game/AcarsPrinter";
import { MaintenanceStrip, MaintenanceTag } from "@/components/game/MaintenanceTag";
import { dueLabel, maintenanceDue, maintenanceDueConfig } from "@/lib/maintenance";
import { FreelancerCard } from "@/components/game/FreelancerCard";
import { forfeitNotice, privateHangarQuery } from "@/lib/private-hangar";
import { isFreelancer } from "@/lib/freelancer";
import { TransactionHistoryPanel } from "@/components/game/TransactionHistoryPanel";

export const Route = createFileRoute("/_authenticated/dashboard")({
  beforeLoad: async ({ context }) => {
    const c = await context.queryClient.fetchQuery(companyQuery);
    if (!c) throw redirect({ to: "/onboarding" });
  },
  head: () => ({ meta: [{ title: "Dashboard — SmoothSky" }, { name: "description", content: "Your SmoothSky airline balance, fleet, home base and transaction history." }, { property: "og:title", content: "Dashboard — SmoothSky" }, { property: "og:description", content: "Your SmoothSky airline balance, fleet, home base and transaction history." }, { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary_large_image" }] }),
  loader: async ({ context }) => { await context.queryClient.ensureQueryData(basesQuery); await Promise.all([context.queryClient.ensureQueryData(fleetOverviewQuery), context.queryClient.ensureQueryData(companyResultsQuery)]); },
  component: Dashboard,
});


function Dashboard() {
  const { data: bases } = useSuspenseQuery(basesQuery);
  const recover = useServerFn(baseAction);
  const qc = useQueryClient();
  const [restructure, setRestructure] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  // CR-99: read once when the dialog opens, so the warning shows the current amount.
  const privateHangar = useQuery({ ...privateHangarQuery, enabled: restructure, staleTime: 0 });
  const forfeit = forfeitNotice(privateHangar.data, formatCr);
  const [recovering, setRecovering] = useState(false);
  const { data: overview } = useSuspenseQuery(fleetOverviewQuery);
  const [selected, setSelected] = useState<string | null>(null);
  const { data: company } = useSuspenseQuery(companyQuery);
  const { data: economy } = useQuery(economyQuery);
  const c = company;
  const { data: ledger = [] } = useQuery(ledgerQuery(c?.id ?? ""));
  const { data: fleet = [] } = useQuery(fleetQuery(c?.id ?? ""));
  // CR-53: aircraft due for a check, from caches the Dashboard already holds (no extra request; the operational board
  // query is the same one OperationalFlightsBoard observes).
  const { data: board } = useQuery({ ...operationalBoardQuery(c?.id ?? ""), enabled: !!c?.id });
  const due = useMemo(() => maintenanceDue(overview.fleet, c?.id, maintenanceDueConfig(economy), board?.active ?? []), [overview, c?.id, economy, board]);
  const dueFlags = useMemo(() => new Map(due.map((d) => [d.id, { label: dueLabel(d), tone: d.tone }] as const)), [due]);
  const [fleetFocus, setFleetFocus] = useState<{ id: string; n: number } | null>(null);
  const [dueHover, setDueHover] = useState<string | null>(null);
  const showInFleet = (id: string) => setFleetFocus((f) => ({ id, n: (f?.n ?? 0) + 1 }));
  const balance = bases.health?.balance ?? ledger[0]?.balance_after ?? 0;
  if (!c) return null;
  const hb = c.home_base;
  const freelancer = isFreelancer(c);
  const leaseLimit = freelancer ? 1 : Number(economy?.["max_active_leases"] ?? 3);

  return (
    <AppShell company={c}>
      <section className="dashboard-panorama">
      <DashboardAtmosphere />
      <div className="dashboard-heading relative flex flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 flex-wrap items-center gap-x-8 gap-y-3 lg:shrink-0">
        <div className="min-w-0">
          <p className="readout text-xs uppercase text-amber">SmoothSky Network</p>
          <h1 className="mt-1 break-words text-3xl font-semibold">Operations Center</h1>
        </div>
        {/* CR-149 */}
        <UtcClock />
        </div>
        {/* CR-106: live events sit beside the title, in space the heading already takes. */}
        <CrisisHeadlines />
      </div>
      <DashboardFlightSync key={c.id} companyId={c.id} />
      {freelancer && <FreelancerCard />}

      <div className={`dashboard-kpis relative mt-6 grid gap-4 ${freelancer ? "lg:grid-cols-[1fr_2fr]" : "lg:grid-cols-[1fr_2fr_1fr]"}`}>
        <AirlinePanel company={c} balance={balance} health={bases.health} onRestructure={() => setRestructure(true)} />
        <CompanyResults />
        {!freelancer && <HomeBasePanel companyId={c.id} homeBase={hb} bases={bases.bases as never} active={bases.bases.length} />}
      </div>
      </section>

      {/* CR-50 UI: notice board (2/3) beside Operational flights (1/3); Fleet (1/3) beside Transaction history (2/3). */}
      <div className="mt-6 grid items-stretch gap-8 lg:grid-cols-3">
        <div className="relative flex min-w-0 flex-col lg:col-span-2 lg:block"><CommunityBoard /><MaintenanceTag due={due} onShowInFleet={showInFleet} onHover={setDueHover} />{/* CR-120 */}{!freelancer && <AcarsPrinter key={c.id} companyId={c.id} />}</div>
        <OperationalFlightsBoard companyId={c.id} />
      </div>

      <div className="mt-8 grid items-start gap-8 lg:grid-cols-3">
      <section className={`min-w-0 ${due.length > 0 ? "lg:pt-[92px]" : ""}`}>
        <MaintenanceStrip due={due} onShowInFleet={showInFleet} />
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">Fleet <span className="block text-xs font-normal text-muted-foreground">{fleet.filter(f=>f.ownership === "LEASED").length} / {leaseLimit} leased · {fleet.filter(f=>f.ownership === "OWNED").length} owned · {fleet.filter(f=>f.ownership === "RENTAL").length} rentals</span></h2>
          <Button asChild size="sm" variant="outline"><Link to="/market">Aircraft market</Link></Button>
        </div>
        {fleet.length === 0 ? (
          <div className="mt-3 border-y border-border py-8 text-center">
            <p className="text-muted-foreground">No aircraft in your fleet yet.</p>
            <Button asChild className="mt-4"><Link to="/market">{freelancer ? "Rent or lease an aircraft" : "Lease your first aircraft"}</Link></Button>
          </div>
        ) : (
          <FleetCarousel compact companyId={c.id} fleet={fleet} contractEnd={id => overview.contracts.find(k => k.aircraft_id === id)?.ends_at} onSelect={setSelected} flags={dueFlags} focus={fleetFocus} hoverId={dueHover} />
        )}
      </section>
      <div className="min-w-0 lg:col-span-2"><TransactionHistoryPanel companyId={c.id} /></div>
      </div>

      {selected && (() => { const f = overview.fleet.find(f => f.id === selected); return f ? <AircraftDetails aircraft={f.id} registration={f.registration} baseRate={Number(f.type?.weekly_rate ?? f.weekly_rate)} renewalDiscount={Number(overview.rules.renewal_discount)} onClose={() => setSelected(null)} /> : null; })()}
      <Dialog open={restructure} onOpenChange={open => { if (!recovering) setRestructure(open); }}><DialogContent><DialogTitle>Controlled company restructuring</DialogTitle><DialogDescription>All aircraft will be returned or liquidated at their recorded purchase value. All FBOs will close without refunds. Cash will restart at the current starting-capital setting; company identity and transaction history remain. Finish or cancel active flights first.</DialogDescription>{forfeit && <p role="alert" className="border-2 border-destructive bg-destructive/10 p-3 text-sm font-semibold text-destructive">{forfeit}</p>}{privateHangar.isError && <p role="alert" className="text-sm text-destructive">Could not check your private aircraft and account. Close this window and try again.</p>}<label className="text-sm">Type RESTRUCTURE to confirm<Input aria-label="Restructuring confirmation" value={confirmation} onChange={e => setConfirmation(e.target.value)} className="mt-2" /></label><div className="flex justify-end gap-3"><Button variant="outline" disabled={recovering} onClick={() => setRestructure(false)}>Cancel</Button><Button variant="destructive" disabled={recovering || privateHangar.isFetching || privateHangar.isError || confirmation !== "RESTRUCTURE"} onClick={async () => { setRecovering(true); try { await recover({ data: { action: "restructure", confirmation: "RESTRUCTURE" } }); setRestructure(false); setConfirmation(""); await qc.invalidateQueries(); toast.success("Company restructured — history retained"); } catch (e) { toast.error(e instanceof Error ? displayTerminology(e.message) : "Restructuring failed"); } finally { setRecovering(false); } }}>Confirm restructuring</Button></div></DialogContent></Dialog>
    </AppShell>
  );
}
