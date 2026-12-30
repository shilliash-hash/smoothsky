import { lazy, Suspense, useState } from "react";
import { ClientOnly } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Eye, Fuel, Briefcase, Wrench, Plane, CircleDot, Star, Warehouse } from "lucide-react";
import { getPublicCompanyProfile } from "@/lib/leaderboard.functions";
import { dossierBases } from "@/lib/leaderboard-rules";
import { SupporterBadge } from "./SupporterBadge";
import { PublicReputationPanel } from "./ReputationBadge";
import { isSpecializationLeague, LEAGUE_META } from "@/lib/specialization-leagues";
import { publicRoutesQuery } from "@/lib/route-pledges";
import { connectionsFlownQuery } from "@/lib/connections";

const NetworkMiniMap = lazy(() => import("./NetworkMiniMap"));
const mapFallback = <div className="aspect-square w-full animate-pulse border border-border bg-panel" />;

export function CompanyDossier({ icao, open, onOpenChange }: { icao: string | null; open: boolean; onOpenChange: (o: boolean) => void }) {
  const fn = useServerFn(getPublicCompanyProfile);
  const { data: p, isLoading } = useQuery({ queryKey: ["public-company", icao], queryFn: () => {
    if (!icao) return null;
    return fn({ data: { icao } });
  }, enabled: open && !!icao, staleTime: 5 * 60_000 });
  const [all, setAll] = useState(false);
  const flights = p ? (all ? p.flights : p.flights.slice(0, 6)) : [];
  const owned = p?.fleet.filter(f => f.ownership === "OWNED").length ?? 0;
  const { hubBase, satellites } = dossierBases(p?.hub.icao ?? "", p?.bases ?? []);
  return <Dialog open={open} onOpenChange={o => { onOpenChange(o); if (!o) setAll(false); }}>
    <DialogContent className="max-h-[90vh] w-[94vw] max-w-6xl overflow-y-auto">
      <DialogHeader>
        <DialogTitle className="flex flex-wrap items-center gap-2"><span className="readout rounded-sm border border-primary px-1.5 text-sm text-primary">{p?.icao_code ?? icao}</span>{p?.name ?? "Airline dossier"}{p?.is_supporter && <SupporterBadge />}</DialogTitle>
        {p && <LeagueBadges badges={p.league_badges} tiers={p.butter_tiers} asOf={p.leagues_as_of} />}
        {p?.alliance && <p className="readout text-xs uppercase text-muted-foreground">Alliance <span className="text-primary">[{p.alliance.tag}]</span> {p.alliance.name}</p>}
        {p && <ConnectionsFlown icao={p.icao_code} open={open} />}
        {p && <SeasonTrophies trophies={p.season_trophies} betaPilot={p.beta_pilot} />}
        {p && <AirliftBadges badges={p.airlift_badges} />}
        {p?.reputation && <PublicReputationPanel reputation={p.reputation} />}
        <DialogDescription className="readout text-xs uppercase">{p ? <>CEO {p.owner} · Main hub {p.hub.icao} ({p.hub.name}) · Fleet {p.fleet.length} ({owned} owned · {p.fleet.length - owned} leased/rented)</> : "Public operations dossier"}</DialogDescription>
      </DialogHeader>
      {isLoading && <p className="py-10 text-center text-muted-foreground">Loading dossier…</p>}
      {!isLoading && !p && <p className="py-10 text-center text-muted-foreground">This airline has no public profile.</p>}
      {p && <>
        <div className="grid gap-4 md:grid-cols-[minmax(0,360px)_1fr]">
          <ClientOnly fallback={mapFallback}><Suspense fallback={mapFallback}><NetworkMiniMap profile={p} /></Suspense></ClientOnly>
          <div className="space-y-4">
            <section><h3 className="readout mb-2 text-xs uppercase text-amber">Hubs & FBOs</h3>
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2 text-sm"><Star className="h-3.5 w-3.5 shrink-0 text-amber" /><span className="readout">{p.hub.icao}</span><span className="min-w-0 break-words text-muted-foreground">{p.hub.name} · Main hub</span>{hubBase && <FboCapabilities base={hubBase} />}</div>
                 {satellites.map(b => <div key={b.icao} className="flex flex-wrap items-center gap-2 text-sm">
                  <CircleDot className="h-3.5 w-3.5 shrink-0 text-primary" /><span className="readout">{b.icao}</span><span className="min-w-0 break-words text-xs text-muted-foreground">{b.name} · Satellite</span>
                  <FboCapabilities base={b} />
                </div>)}

                {satellites.length === 0 && <p className="text-xs text-muted-foreground">No satellite FBOs.</p>}
              </div>
            </section>
            <ScheduledNetwork icao={p.icao_code} open={open} />
            <section><h3 className="readout mb-2 text-xs uppercase text-amber">Fleet</h3>
              <div className="max-h-64 space-y-1 overflow-y-auto">
                {p.fleet.map(a => <div key={a.registration} className="flex items-center justify-between gap-2 border-b border-border py-1 text-sm">
                  <div className="min-w-0"><span className="readout text-primary">{a.registration}</span> <span className="text-xs text-muted-foreground">{a.model} · {a.ownership.toLowerCase()}</span></div>
                  {a.flight ? <span className="readout flex shrink-0 items-center gap-1 text-xs text-primary"><Plane className="h-3 w-3 animate-pulse" />{a.flight.status === "DISPATCHED" ? "DISPATCHED" : a.flight.status === "DIVERTED" ? "DIVERTED" : "EN ROUTE"} · {a.flight.origin}→{a.flight.destination}</span>
                    : <span className="readout shrink-0 text-xs text-muted-foreground">● {a.location}</span>}
                </div>)}
                {p.fleet.length === 0 && <p className="text-xs text-muted-foreground">No active aircraft.</p>}
              </div>
            </section>
          </div>
        </div>
        <section className="mt-2"><div className="mb-2 flex items-center justify-between"><h3 className="readout text-xs uppercase text-amber">Recent flight log · {flights.length} of {p.flights.length}</h3>
          {p.flights.length > 6 && <Button size="sm" variant="outline" onClick={() => setAll(v => !v)}>{all ? "Show less" : `Show more (${p.flights.length})`}</Button>}</div>
          <div className="divide-y divide-border border-y border-border">
            {flights.map((f, i) => <div key={i} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2 text-sm">
              <div className="readout"><span className="text-primary">{f.flight_number ?? "—"}</span> · {f.origin} → {f.destination} <span className="text-muted-foreground">· {f.distance_nm} NM · {f.registration} {f.model}</span></div>
              <div className="readout text-xs text-muted-foreground">{f.pax}/{f.seats} PAX{f.cargo_kg > 0 ? ` · ${Math.round(f.cargo_kg)} kg` : ""} · {(f.minutes / 60).toFixed(1)} h · <span className={f.status === "COMPLETED" ? "" : "text-primary"}>{f.status.replace("_", " ")}</span> · {new Date(f.date).toLocaleDateString("en-GB")}</div>
            </div>)}
            {p.flights.length === 0 && <p className="py-6 text-center text-xs text-muted-foreground">No flights yet.</p>}
          </div>
        </section>
        <p className="text-[11px] text-muted-foreground">Public operational data only — no revenue, costs or cash balances are shared.</p>
      </>}
    </DialogContent>
  </Dialog>;
}

function FboCapabilities({ base }: { base: { fuel: boolean; handling: boolean; maintenance: boolean; warehouse?: boolean } }) {
  const badge = "readout flex items-center gap-1 rounded-sm border border-border px-1.5 text-[10px] uppercase";
  return <span className="ml-auto flex shrink-0 items-center gap-1.5 whitespace-nowrap">
    {base.fuel && <span className={badge}><Fuel className="h-3 w-3" />Fuel</span>}
    {base.handling && <span className={badge}><Briefcase className="h-3 w-3" />Handling</span>}
    {base.maintenance && <span className={badge}><Wrench className="h-3 w-3" />Maint.</span>}
    {base.warehouse && <span className={badge}><Warehouse className="h-3 w-3" />Warehouse</span>}
  </span>;
}

export function PublicDossierButton({ icao }: { icao: string }) {
  const [open, setOpen] = useState(false);
  return <><Button variant="outline" size="sm" onClick={() => setOpen(true)}><Eye className="mr-1.5 h-4 w-4" />Public Dossier</Button><CompanyDossier icao={icao} open={open} onOpenChange={setOpen} /></>;
}

const MEDAL = ["", "🥇", "🥈", "🥉"];
/** docs/sql/0133: Airlift badges from the same dossier request (participant per company, Pioneer top 3 pilots). */
function AirliftBadges({ badges }: { badges: { kind: "PARTICIPANT" | "PIONEER"; rank: number | null; title: string; date: string }[] | undefined }) {
  const list = (badges ?? []).slice(0, 6);
  if (list.length === 0) return null;
  return <ul aria-label="Airlift badges" className="flex flex-wrap gap-1.5">
    {list.map((b, i) => <li key={`${b.kind}-${b.date}-${i}`} title={`${b.title} · ${new Date(b.date).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" })}`}
      className="readout max-w-[22rem] truncate rounded-sm border border-amber/40 bg-amber/10 px-1.5 py-0.5 text-[11px] text-amber">
      {b.kind === "PIONEER" ? `${MEDAL[b.rank ?? 0] ?? ""} 🛩 Airlift Pioneer` : "🤝 Airlift"} · {b.title}</li>)}
  </ul>;
}
/** docs/sql/0154 (CR-64): permanent season trophies + Beta Pilot badge, from the same dossier request. */
function SeasonTrophies({ trophies, betaPilot }: { trophies: { season: string; season_name: string; league: string; place: number }[] | undefined; betaPilot: boolean | undefined }) {
  const list = (trophies ?? []).filter(t => isSpecializationLeague(t.league) && t.place >= 1 && t.place <= 3);
  if (list.length === 0 && !betaPilot) return null;
  return <ul aria-label="Season trophies" className="flex flex-wrap gap-1.5">
    {betaPilot && <li title="Flew in the Beta Season" className="readout rounded-sm border border-primary/40 bg-primary/10 px-1.5 py-0.5 text-[11px] text-primary">🧪 Beta Pilot</li>}
    {list.map(t => { const m = LEAGUE_META[t.league as keyof typeof LEAGUE_META]; return <li key={`${t.season}-${t.league}`} title={`${m.title} · ${t.season_name}`} className="readout rounded-sm border border-amber/40 bg-amber/10 px-1.5 py-0.5 text-[11px] text-amber">{MEDAL[t.place]} {m.icon} {m.title} · {t.season_name}</li>; })}
  </ul>;
}
/** docs/sql/0128: TOP-3 Specialization League placements and Butter Boss tiers, from the same dossier request. */
function LeagueBadges({ badges, tiers, asOf }: { badges: { league: string; rank: number }[] | undefined; tiers: number[] | undefined; asOf: string | null | undefined }) {
  const known = (badges ?? []).filter(b => isSpecializationLeague(b.league) && b.rank >= 1 && b.rank <= 3);
  if (known.length === 0 && !(tiers ?? []).length) return null;
  const stamp = asOf ? `League standings as of ${new Date(asOf).toLocaleString("en-GB", { timeZone: "UTC", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}Z` : "League standings";
  return <ul aria-label="League placements" title={stamp} className="flex flex-wrap gap-1.5">
    {known.map(b => { const m = LEAGUE_META[b.league as keyof typeof LEAGUE_META]; return <li key={b.league} className="readout rounded-sm border border-amber/40 bg-amber/10 px-1.5 py-0.5 text-[11px] text-amber">{MEDAL[b.rank]} {m.icon} {m.title}</li>; })}
    {(tiers ?? []).map(t => <li key={`t${t}`} className="readout rounded-sm border border-amber/40 bg-amber/10 px-1.5 py-0.5 text-[11px] text-amber">🧈 Butter Boss T{t}</li>)}
  </ul>;
}

/** CR-136: a favour to other airlines leaves a trace here. No SC and no reputation behind it. */
function ConnectionsFlown({ icao, open }: { icao: string; open: boolean }) {
  const { data: pax } = useQuery(connectionsFlownQuery(icao, open && !!icao));
  if (!pax) return null;
  return <p className="readout text-xs uppercase text-muted-foreground">Connecting passengers flown for other airlines <span className="text-amber">{pax.toLocaleString("en-US")}</span></p>;
}

/** CR-100: public scheduled routes (number, pair, streak). One small read when the dossier opens; hidden when there are none. */
function ScheduledNetwork({ icao, open }: { icao: string; open: boolean }) {
  const { data: routes = [] } = useQuery(publicRoutesQuery(icao, open && !!icao));
  if (routes.length === 0) return null;
  return <section><h3 className="readout mb-2 text-xs uppercase text-amber">Scheduled network</h3>
    <div className="space-y-1">
      {routes.map(r => <div key={r.flight_number} className="flex flex-wrap items-center gap-2 border-b border-border py-1 text-sm">
        <span className="readout rounded border border-border px-1.5 text-xs text-amber">{r.flight_number}</span>
        <span className="readout">{r.hub_icao} ⇄ {r.other_icao}</span>
        <span className={`readout ml-auto rounded-full px-2 py-0.5 text-[11px] ${!r.started ? "bg-secondary text-muted-foreground" : r.frozen ? "bg-radar-range/15 text-radar-range" : r.streak > 0 ? "bg-primary/15 text-primary" : "bg-secondary text-foreground"}`}>
          {!r.started ? "Starts Monday" : r.frozen ? "Paused this week" : r.streak > 0 ? `Reliable · ${r.streak} ${r.streak === 1 ? "week" : "weeks"}` : "New route"}</span>
      </div>)}
    </div>
    <p className="mt-1 text-[11px] text-muted-foreground">Routes this airline promised to fly every week. Weekly targets are private.</p>
  </section>;
}
