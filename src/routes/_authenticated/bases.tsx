import { displayTerminology } from "@/lib/display-terminology";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { useQuery, useSuspenseQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { Landmark, Fuel, Wrench, Plus, Check, Home, Power, Undo2, Info } from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/game/AppShell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { basesQuery } from "@/lib/bases";
import { baseAction, getBasePreview } from "@/lib/bases.functions";
import { canOpenBase, canInvest, fboScaledCost, decommissionMsLeft, formatCountdown, hqRelocationBlock, hqRelocationHint, type DecommissionPreview, type RelocationPreview } from "@/lib/bases-rules";
import { companyQuery, economyQuery } from "@/lib/game";
import { isFreelancer } from "@/lib/freelancer";
import { useAirportSearch, MIN_SEARCH_CHARS } from "@/lib/airport-search";
import { RouteError } from "@/components/game/RouteError";
import { formatCr } from "@/lib/rules";
import { useVisibleTiers } from "@/lib/airport-tiers";
import { TierPills } from "@/components/game/TierPills";
import { AirportPanel } from "@/components/game/AirportPanel";
import { MaintenanceBayL2 } from "@/components/game/MaintenanceBayL2";
import { CommercialFboPanel } from "@/components/game/CommercialFboPanel";
import { commercialUpkeep } from "@/lib/commercial-fbo";
import { ScheduledRoutes } from "@/components/game/ScheduledRoutes";
import { CommodityWarehouses } from "@/components/game/CommodityWarehouse";
import { WarehouseModule } from "@/components/game/WarehouseModule";

export const Route = createFileRoute("/_authenticated/bases")({
  loader: async ({ context }) => { const company = await context.queryClient.ensureQueryData(companyQuery); if (!company) throw redirect({ to: "/onboarding" }); if (isFreelancer(company)) throw redirect({ to: "/dashboard" }); await Promise.all([context.queryClient.ensureQueryData(basesQuery), context.queryClient.ensureQueryData(economyQuery)]); },
  errorComponent: RouteError,
  head: () => ({ meta: [{ title: "Company bases — SmoothSky" }, { name: "description", content: "Manage your main and satellite SmoothSky bases, operating modules and weekly costs." }, { property: "og:title", content: "Company bases — SmoothSky" }, { property: "og:description", content: "Company FBO infrastructure, fuel contracts and operating discounts." }, { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary_large_image" }] }),
  component: Bases,
});
const modules = [ { key: "fuel", flag: "has_fuel_contract", label: "Fuel Contract", icon: Fuel }, { key: "maintenance", flag: "has_maintenance_bay", label: "Maintenance Bay", icon: Wrench } ] as const;
/** Local wall clock for the closing countdown. No network: ticks once a minute and only while a closure is pending. */
function useMinuteClock(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { if (!active) return; setNow(Date.now()); const t = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(t); }, [active]);
  return now;
}
/** Amber explanation (same palette as other warnings) — always visible text, so it also works on touch screens. */
function AmberHint({ children }: { children: React.ReactNode }) { return <p role="note" className="mt-3 flex items-start gap-2 rounded border border-amber/40 bg-amber/10 p-2 text-xs text-amber"><Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />{children}</p>; }
function Bases() {
  const { data: company } = useSuspenseQuery(companyQuery);
  const { data } = useSuspenseQuery(basesQuery);
  const { data: rules } = useSuspenseQuery(economyQuery);
  const action = useServerFn(baseAction);
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState("");
  const [airport, setAirport] = useState(company?.home_base_icao ?? "");
  const [type, setType] = useState<"MAIN" | "SATELLITE">(data.bases.some(b => b.base_type === "MAIN") ? "SATELLITE" : "MAIN");
  const [confirmation, setConfirmation] = useState<Parameters<typeof action>[0]["data"] | null>(null);
  const loadPreview = useServerFn(getBasePreview);
  const now = useMinuteClock(data.bases.some(b => b.decommission_effective_at));
  const previewInput = confirmation?.action === "decommission" ? ({ kind: "decommission", base: confirmation.base } as const) : confirmation?.action === "relocate" ? ({ kind: "relocate", airport: confirmation.airport } as const) : null;
  const preview = useQuery({ queryKey: ["base-preview", previewInput], enabled: previewInput !== null, staleTime: 60_000, gcTime: 120_000, refetchOnWindowFocus: false, refetchOnReconnect: false, refetchInterval: false, retry: false, queryFn: () => loadPreview({ data: previewInput! }) });
  const hasMain = data.bases.some(b => b.base_type === "MAIN");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = data.bases.find(b => b.id === selectedId) ?? data.bases.find(b => b.airport_icao === company?.home_base_icao) ?? data.bases.find(b => b.base_type === "MAIN") ?? data.bases[0];
  const invest = data.health ? canInvest(data.health.status) : false;
  const number = (key: string) => Number(rules[key] ?? 0);
  const hqBlock = hqRelocationBlock({ invest, vacationStartsAt: company?.vacation_starts_at ?? null, vacationEndsAt: company?.vacation_ends_at ?? null, hqRelocatedAt: company?.hq_relocated_at ?? null, cooldownDays: Number(rules["hq_relocation_cooldown_days"] ?? 14), now });
  const [airportSize, setAirportSize] = useState<number | null>(null);
  const scaled = (key: string) => fboScaledCost(number(key), rules["fob_size_multipliers"], airportSize);
  const [tiers, setTiers] = useVisibleTiers();
  const found = useAirportSearch(filter, tiers);
  const matches = (filter.trim().length >= MIN_SEARCH_CHARS ? found.data ?? [] : []).filter(a => !data.bases.some(b => b.airport_icao === a.icao)).slice(0, 50);
  async function execute() {
    if (!confirmation) return;
    setBusy(true);
    try { await action({ data: confirmation }); if (confirmation.action === "open") { setType("SATELLITE"); setAirport(""); setFilter(""); } setConfirmation(null); await qc.invalidateQueries(); toast.success(confirmation.action === "decommission" ? "Decommissioning started" : confirmation.action === "cancel_decommission" ? "Decommissioning cancelled" : confirmation.action === "relocate" ? "HQ relocated" : "Base investment recorded"); } catch (e) { toast.error(e instanceof Error ? displayTerminology(e.message) : "Investment failed"); } finally { setBusy(false); }
  }
  return <AppShell company={company}>
    <div className="flex flex-wrap items-end justify-between gap-4"><div><p className="readout text-xs uppercase text-amber">Infrastructure · Company network</p><h1 className="mt-1 text-3xl font-semibold">Company bases</h1></div><span className="readout text-sm text-muted-foreground">{data.bases.filter(b => b.base_type === "MAIN").length} / 1 Main · {data.bases.filter(b => b.base_type === "SATELLITE").length} / 2 Satellite</span></div>
    <div className="mt-5 flex flex-wrap gap-6 border-y border-border py-4 readout text-sm"><span>Cash {formatCr(data.health?.balance ?? 0)}</span><span>Weekly obligations {formatCr(data.health?.weekly_obligations ?? 0)}</span></div>
    {!invest && <p role="alert" className="mt-4 text-destructive">Outstanding obligations · New investments suspended</p>}
    <section className="mt-7 grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] lg:items-start">
      <div className="space-y-5">
      {data.bases.map(b => { const weekly = number(`fob_${b.base_type.toLowerCase()}_upkeep`) + modules.reduce((sum, m) => sum + (b[m.flag] ? number(`fob_${m.key}_upkeep`) : 0), 0) + (b.has_warehouse ? number("fob_warehouse_upkeep") : 0) + commercialUpkeep(rules, Number((b as { commercial_tier?: number }).commercial_tier ?? 0), b.airport?.size); return <article key={b.id} className={`instrument p-5 ${selected?.id === b.id ? "ring-1 ring-primary/60" : ""}`}>
        <button type="button" aria-pressed={selected?.id === b.id} aria-label={`Show airport ${b.airport_icao}`} onClick={() => setSelectedId(b.id)} className="block w-full text-left"><div className="flex items-center gap-3"><Landmark className="h-6 w-6 text-amber" /><div><p className="text-xs uppercase text-muted-foreground">{b.base_type} FBO</p><h2 className="readout text-xl text-primary">{b.airport_icao}</h2></div>{b.airport_icao === company?.home_base_icao && <span className="readout ml-auto rounded border border-primary px-2 py-0.5 text-xs text-primary">HQ</span>}</div><p className="mt-2 min-h-10 text-sm text-muted-foreground">{b.airport?.name}</p></button>
        <p className="mt-3 flex items-start gap-2 text-xs text-primary"><Check className="h-4 w-4 shrink-0" />Free ground handling (0 SC) at this airport</p>
        <div className="mt-4 space-y-4">{modules.map(m => <div key={m.key} className="border-t border-border pt-3"><div className="flex items-center justify-between gap-2"><span className="flex items-center gap-2 text-sm"><m.icon className="h-4 w-4" />{m.label}</span>{b[m.flag] ? <Check aria-label="Installed" className="h-4 w-4 text-success" /> : <Button size="sm" variant="outline" disabled={busy || !invest || Boolean(b.decommission_requested_at) || (data.health?.balance ?? 0) < number(`fob_${m.key}_setup`)} onClick={() => setConfirmation({ action: "module", base: b.id, module: m.key })}><Plus className="h-3 w-3" />Install</Button>}</div><p className="mt-1 text-xs text-muted-foreground">{(number(`fob_${m.key}_discount`) * 100).toFixed(0)}% discount · {formatCr(number(`fob_${m.key}_upkeep`))}/week{!b[m.flag] && ` · ${formatCr(number(`fob_${m.key}_setup`))} setup`}</p>{m.key === "maintenance" && b.has_maintenance_bay && <MaintenanceBayL2 base={b.id} level={Number((b as { maintenance_level?: number }).maintenance_level ?? 1)} cost={Number(rules["fob_maintenance_l2_setup"] ?? 140000)} sharePct={Number(rules["mx_guest_owner_share"] ?? 0.2)} balance={data.health?.balance ?? 0} blocked={!invest || Boolean(b.decommission_requested_at)} />}</div>)}
          {(b.has_warehouse || (rules["warehouse_enabled"] === true && rules["fob_warehouse_setup"] != null)) && <WarehouseModule base={b.id} airport={b.airport_icao} installed={b.has_warehouse} setup={number("fob_warehouse_setup")} upkeep={number("fob_warehouse_upkeep")} capacityKg={number("warehouse_capacity_kg")} balance={data.health?.balance ?? 0} blocked={!invest || Boolean(b.decommission_requested_at)} />}
        </div>
        <CommercialFboPanel base={b.id} tier={Number((b as { commercial_tier?: number }).commercial_tier ?? 0)} balance={data.health?.balance ?? 0} blocked={!invest || Boolean(b.decommission_requested_at)} />
        <p className="readout mt-5 border-t border-border pt-3 text-sm">{formatCr(weekly)} / week</p><p className="mt-1 text-xs text-muted-foreground">Next payment · {new Date(b.next_payment_due).toLocaleDateString("en-US")}</p>
        {b.decommission_effective_at && <p role="status" className="mt-3 text-xs text-amber">Closing in {formatCountdown(decommissionMsLeft(b.decommission_effective_at, now) ?? 0)} · operating and paying upkeep until then</p>}
        <div className="mt-4 flex flex-wrap gap-2">
          {b.airport_icao !== company?.home_base_icao && !b.decommission_requested_at && <Button size="sm" variant="outline" disabled={busy || hqBlock !== null} onClick={() => setConfirmation({ action: "relocate", airport: b.airport_icao })}><Home className="h-3 w-3" />{b.base_type === "SATELLITE" ? "Relocate HQ here" : "Move HQ here"}</Button>}
          {b.base_type === "SATELLITE" && !b.decommission_requested_at && <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirmation({ action: "decommission", base: b.id })}><Power className="h-3 w-3" />Schedule closure</Button>}
          {b.decommission_requested_at && <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirmation({ action: "cancel_decommission", base: b.id })}><Undo2 className="h-3 w-3" />Cancel closure</Button>}
        </div>
        {(() => { const hint = hqRelocationHint(b, company?.home_base_icao, data.bases, hqBlock); return hint ? <AmberHint>{hint}</AmberHint> : null; })()}
      </article>; })}
      </div>
      <div className="min-w-0 lg:sticky lg:top-4">{selected ? <AirportPanel key={selected.id} icao={selected.airport_icao} airport={selected.airport} baseType={selected.base_type} isHq={selected.airport_icao === company?.home_base_icao} /> : <div className="instrument p-5 text-sm text-muted-foreground">Open your first FBO below to see its airport diagram here.</div>}</div>
    </section>
    <ScheduledRoutes />
    <CommodityWarehouses />
    <section className="mt-8 border-y border-border py-5"><h2 className="text-lg font-semibold">Open an FBO</h2><div className="mt-4 grid items-end gap-4 sm:grid-cols-2"><label className="text-sm">Base type<Select value={type} onValueChange={v => setType(v === "MAIN" ? "MAIN" : "SATELLITE")}><SelectTrigger aria-label="Base type" className="mt-2"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="MAIN">Main FBO</SelectItem><SelectItem value="SATELLITE">Satellite FBO</SelectItem></SelectContent></Select></label><label className="text-sm">Airport search<Input aria-label="Search base airports" className="mt-2" placeholder="Type 2+ letters: ICAO, airport or city" value={filter} onChange={e => setFilter(e.target.value)} /></label></div>
      <div className="mt-4"><TierPills tiers={tiers} onChange={setTiers} /></div><div className="mt-3 max-h-56 overflow-y-auto divide-y divide-border">{matches.map(a => <Button key={a.icao} variant="ghost" aria-pressed={airport === a.icao} className={`h-auto w-full justify-start gap-3 rounded-none py-3 whitespace-normal text-left ${airport === a.icao ? "bg-accent" : ""}`} onClick={() => { setAirport(a.icao); setAirportSize(a.size ?? null); }}><span className="readout text-primary">{a.icao}</span><span className="text-xs text-muted-foreground">{a.name}</span></Button>)}</div>
      <div className="mt-5 flex flex-wrap items-center justify-between gap-4"><p className="readout text-sm">{airport || "Select airport"}{airportSize != null && ` (Size ${airportSize})`} · Setup {formatCr(scaled(`fob_${type.toLowerCase()}_setup`))} · {formatCr(scaled(`fob_${type.toLowerCase()}_upkeep`))}/week</p><Button disabled={busy || !invest || !airport || data.bases.some(b => b.airport_icao === airport) || !canOpenBase(type, data.bases) || (data.health?.balance ?? 0) < scaled(`fob_${type.toLowerCase()}_setup`)} onClick={() => setConfirmation({ action: "open", airport, type })}><Landmark className="h-4 w-4" />Open {type === "MAIN" ? "Main" : "Satellite"} FBO</Button></div>
      {!hasMain && <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4"><p className="text-xs text-muted-foreground">No Main FBO yet: you can still move your HQ (delivery point for new leases and rentals) to the selected airport.</p><Button variant="outline" disabled={busy || hqBlock !== null || !airport || airport === company?.home_base_icao} onClick={() => setConfirmation({ action: "relocate", airport })}><Home className="h-4 w-4" />Relocate HQ to {airport || "…"}</Button></div>}
      {!hasMain && hqBlock && <AmberHint>{hqBlock.reason}</AmberHint>}
    </section>
    <Dialog open={Boolean(confirmation)} onOpenChange={open => { if (!open && !busy) setConfirmation(null); }}><DialogContent><DialogTitle>{confirmation?.action === "decommission" ? "Decommission Satellite FBO" : confirmation?.action === "cancel_decommission" ? "Cancel decommissioning" : confirmation?.action === "relocate" ? "Relocate HQ" : "Confirm base investment"}</DialogTitle>
      <DialogDescription asChild><div className="space-y-3 text-sm text-muted-foreground">
        {confirmation?.action === "open" && <p>{`Open ${confirmation.type} FBO at ${confirmation.airport} for ${formatCr(scaled(`fob_${confirmation.type.toLowerCase()}_setup`))}. Weekly upkeep starts in seven days. Setup payments are non-refundable.`}</p>}
        {confirmation?.action === "module" && <p>{`Install ${confirmation.module} for ${formatCr(number(`fob_${confirmation.module}_setup`))}. Weekly upkeep increases by ${formatCr(number(`fob_${confirmation.module}_upkeep`))}. Setup payments are non-refundable.`}</p>}
        {confirmation?.action === "cancel_decommission" && <p>The base keeps operating as normal. Nothing is charged for cancelling.</p>}
        {confirmation?.action === "decommission" && (preview.isPending ? <p>Loading impact…</p> : preview.isError ? <p role="alert" className="text-destructive">{displayTerminology(preview.error.message)}</p> : (() => { const p = preview.data as DecommissionPreview; return <>
          <p>{p.airport} stays fully operational for {p.grace_hours} h, so fuel, handling and Maintenance Bay terms keep applying, and its upkeep keeps accruing until closure (about {formatCr(p.upkeep_until_closure)}). The slot stays occupied until then; you can cancel for free before the deadline.</p>
          <p>Invested {formatCr(p.sunk_investment)} in setup and modules is {p.salvage_pct > 0 ? `refunded at ${(p.salvage_pct * 100).toFixed(0)}% (${formatCr(p.salvage)})` : "not refunded"}. Modules lost: {[p.modules.fuel && "Fuel", p.modules.handling && "Handling", p.modules.maintenance && "Maintenance Bay", p.modules.warehouse && "Commodity warehouse (goods left there can no longer be shipped)"].filter(Boolean).join(", ") || "none"}.</p>
          {(p.aircraft_here > 0 || p.active_flights_touching > 0) && <p className="text-amber">{p.aircraft_here} aircraft are based here{p.aircraft_needing_maintenance_here > 0 ? ` (${p.aircraft_needing_maintenance_here} need maintenance — C/D checks will lose the bay discount and the +1 airport level)` : ""}. {p.active_flights_touching} active flight(s) touch this airport; their frozen quotes are not changed.</p>}
          <p>Closing it also removes the airport from your Spot Rental delivery zones.</p></>; })())}
        {confirmation?.action === "relocate" && (preview.isPending ? <p>Loading cost…</p> : preview.isError ? <p role="alert" className="text-destructive">{displayTerminology(preview.error.message)}</p> : (() => { const p = preview.data as RelocationPreview; return p.allowed ? <>
          <p>Move HQ {p.current_hq} → {p.target} for <strong>{formatCr(p.fee ?? 0)}</strong>{p.setup_difference > 0 ? ` (${formatCr(p.base_fee)} relocation + ${formatCr(p.setup_difference)} Main-vs-Satellite setup difference)` : ""}. This is a cost, not an asset, and is non-refundable.</p>
          {p.mode === "SWAP" && <p>{p.target} becomes your Main FBO and {p.main_airport} becomes a Satellite. Installed modules stay on their airports. Both bases are billed pro rata up to now (about {formatCr(p.estimated_prorata_upkeep)}) and their weekly cycles restart today.</p>}
          <p>New leases are delivered to the new HQ and new registrations use its country prefix. Next relocation possible after {p.cooldown_days} days.</p></> : <p role="alert" className="text-destructive">{p.reason}</p>; })())}
      </div></DialogDescription>
      <div className="flex justify-end gap-3"><Button variant="outline" disabled={busy} onClick={() => setConfirmation(null)}>Cancel</Button><Button disabled={busy || (previewInput !== null && (preview.isPending || preview.isError || (confirmation?.action === "relocate" && !(preview.data as RelocationPreview | undefined)?.allowed)))} onClick={execute}>{confirmation?.action === "decommission" ? "Start 96 h closure" : confirmation?.action === "relocate" ? "Relocate HQ" : confirmation?.action === "cancel_decommission" ? "Cancel closure" : "Confirm investment"}</Button></div></DialogContent></Dialog>
  </AppShell>;
}