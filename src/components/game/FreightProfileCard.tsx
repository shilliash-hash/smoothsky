import { useQuery } from "@tanstack/react-query";
import { Package } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { economyQuery } from "@/lib/game";
import { FREIGHT_CATEGORIES, freightBonusPct, industryMatch, industryProfile, type FreightCategory, type ProfileAirport } from "@/lib/freight-matrix";
import type { FreightMarket } from "@/lib/freight-market";

const Chip = ({ c, tone }: { c: FreightCategory; tone: "primary" | "muted" | "amber" }) => (
  <span title={FREIGHT_CATEGORIES[c].label} className={`readout rounded-sm border px-1.5 py-0.5 text-[10px] ${tone === "amber" ? "border-amber text-amber" : tone === "primary" ? "border-primary text-primary" : "border-border text-muted-foreground"}`}>{FREIGHT_CATEGORIES[c].short}</span>
);

type Boom = { airport_icao: string; expires_at: string };
const boomsQuery = {
  queryKey: ["industry-booms"], staleTime: 30000,
  queryFn: async (): Promise<Boom[]> => {
    const { data, error } = await (supabase as unknown as { from: (t: string) => { select: (s: string) => { gt: (c: string, v: string) => Promise<{ data: Boom[] | null; error: unknown }> } } })
      .from("company_industry_booms").select("airport_icao,expires_at").gt("expires_at", new Date().toISOString());
    if (error) return [];
    return data ?? [];
  },
};
const num = (v: unknown, d: number) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const hoursLeft = (iso: string) => Math.max(0, Math.round((new Date(iso).getTime() - Date.now()) / 3600000));
const pctLabel = (value: number) => `${Math.round(value * 100)}%`;

function MarketBar({ label, pct, detail, tone = "primary" }: { label: string; pct: number; detail: string; tone?: "primary" | "amber" }) {
  const percent = Math.max(0, Math.min(100, Math.round(pct * 100)));
  return <div className="mt-2 grid gap-1.5 sm:grid-cols-[112px_minmax(90px,1fr)_auto] sm:items-center">
    <span className="readout text-[10px] uppercase text-muted-foreground">{label}</span>
    <div className="flex items-center gap-2">
      <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-sm bg-muted" role="img" aria-label={`${label} ${percent}%`}>
        <div className={tone === "amber" ? "h-full bg-amber" : "h-full bg-primary"} style={{ width: `${percent}%` }} />
      </div>
      <span className={`readout w-9 text-right text-[10px] ${tone === "amber" ? "text-amber" : "text-primary"}`}>{percent}%</span>
    </div>
    <span className="readout text-[10px] text-muted-foreground sm:text-right">{detail}</span>
  </div>;
}

/** Dynamic values come from the shared SQL quote and are frozen in the flight contract at dispatch. */
export function FreightProfileCard({ origin, destination, market = null, frozen }: { origin: ProfileAirport; destination: ProfileAirport | null; market?: FreightMarket | null; frozen?: { branch?: string | undefined; match: boolean } | undefined }) {
  const { data: eco } = useQuery(economyQuery);
  const { data: booms = [] } = useQuery(boomsQuery);
   const cr33Profile = (ap: ProfileAirport & { freight_code?: number }, extraCat?: FreightCategory | null) => {
    const code = Number(ap.freight_code ?? 0);
       if (!code) {
      const base = industryProfile(ap);
      const exp = extraCat && !base.exports.includes(extraCat) ? [extraCat, ...base.exports].slice(0, 3) : base.exports;
      return { ...base, exports: exp };
    }
    const arch = code & 15;
    const flags = code >> 4;
    const expMap: Record<number, FreightCategory[]> = {
      0: ["ECOMMERCE_LUXURY", "AEROSPACE_AUTO"],
      1: ["ELECTRONICS", "PHARMA_COLD", "AEROSPACE_AUTO"],
      2: ["AEROSPACE_AUTO", "ECOMMERCE_LUXURY"],
      3: [],
      4: ["MINING_OFFSHORE"],
      5: ["PERISHABLE"],
      6: ["PERISHABLE"],
      7: [],
    };
    const impMap: Record<number, FreightCategory[]> = {
      0: ["ECOMMERCE_LUXURY", "ELECTRONICS"],
      1: ["PERISHABLE", "MINING_OFFSHORE"],
      2: ["ELECTRONICS", "PHARMA_COLD"],
      3: ["PERISHABLE", "PHARMA_COLD", "AEROSPACE_AUTO"],
      4: ["MINING_OFFSHORE", "AEROSPACE_AUTO", "PERISHABLE"],
      5: ["AEROSPACE_AUTO", "PHARMA_COLD"],
      6: ["AEROSPACE_AUTO", "ELECTRONICS"],
      7: ["PERISHABLE", "ECOMMERCE_LUXURY", "PHARMA_COLD"],
    };
    const exports = [...(expMap[arch] ?? [])];
    if ((flags & 2) !== 0 && !exports.includes("PERISHABLE")) exports.unshift("PERISHABLE");
    if ((flags & 1) !== 0 && !exports.includes("MINING_OFFSHORE")) exports.unshift("MINING_OFFSHORE");
    if (extraCat && !exports.includes(extraCat)) exports.unshift(extraCat);
    const imports = [...(impMap[arch] ?? [])];
    return { ...industryProfile(ap), exports: exports.slice(0, 3), imports: imports.slice(0, 3) };
  };

  // Route Board rows carry the branch/match frozen by get_route_board; they win over live quotes.
  const frozenBranch = frozen?.branch && frozen.branch in FREIGHT_CATEGORIES ? frozen.branch as FreightCategory : null;
  const branch: FreightCategory | null = frozen ? frozenBranch : market?.specialist_category ?? null;
  const branchMatch = frozen ? frozen.match && !!frozenBranch : !!market?.selected_match;
  const authoritative = !!frozen || !!market;
  const o = cr33Profile(origin, branch);
  const dRaw = destination ? cr33Profile(destination, null) : null;
  const d = dRaw && branchMatch && branch && !dRaw.imports.includes(branch) ? { ...dRaw, imports: [branch, ...dRaw.imports].slice(0, 3) } : dRaw;
  const match = authoritative
    ? (branchMatch && branch ? [branch] : [])
    : (d ? industryMatch(o, d) : []);
  const cfg = { highDemand: num(eco?.["freight_high_demand_bonus"], 0.2), boomRate: num(eco?.["freight_boom_rate_bonus"], 0.25), maxMultiplier: num(eco?.["freight_max_multiplier"], 1.5) };
  const originBoom = booms.find(b => b.airport_icao === origin.icao);
  const destBoom = destination ? booms.find(b => b.airport_icao === destination.icao) : undefined;
  const legacyPct = freightBonusPct(match.length > 0, !!originBoom, cfg);
  const pct = market?.demand_bonus_pct ?? legacyPct;
  const hours = num(eco?.["freight_boom_duration_hours"], 48);
  const selectedCategory = market?.specialist_category ? FREIGHT_CATEGORIES[market.specialist_category] : null;
  return (
    <div className="mb-5 border border-border bg-panel p-3 text-sm">
      <p className="readout mb-2 flex items-center gap-2 text-xs uppercase text-muted-foreground"><Package className="h-3 w-3" />Air freight matrix</p>
      {originBoom && <p className="mb-2 flex flex-wrap items-center gap-1 rounded-sm border border-amber px-2 py-1 text-xs text-amber" title="Production Boom: triggered by a matching specialist freight delivery that fulfilled local supply chain needs. For 48 hours, outbound industrial output surges, raising the bonus ceiling on matching specialist exports."><span>PRODUCTION BOOM ACTIVE at {origin.icao}: {market ? `up to +${Math.round(cfg.boomRate * 100)}% on matched exports` : `+${Math.round(cfg.boomRate * 100)}% on outbound freight`} · {hoursLeft(originBoom.expires_at)}h left</span><span aria-hidden className="cursor-help">ⓘ</span></p>}
      <div className="flex flex-wrap items-center gap-1.5"><span className="readout w-28 text-xs">{origin.icao} exports</span>{o.exports.length ? o.exports.map(c => <Chip key={c} c={c} tone={match.includes(c) ? "amber" : "primary"} />) : <span className="readout text-[10px] text-muted-foreground">Air Mail only</span>}<span className="readout text-[10px] text-muted-foreground">+ Air Mail {o.airMailKg[0]}–{o.airMailKg[1]} kg</span></div>
      {d && destination && <div className="mt-1.5 flex flex-wrap items-center gap-1.5"><span className="readout w-28 text-xs">{destination.icao} demands</span>{d.imports.map(c => <Chip key={c} c={c} tone={match.includes(c) ? "amber" : "muted"} />)}{destBoom && <span className="readout text-[10px] text-amber">boom {hoursLeft(destBoom.expires_at)}h</span>}</div>}

      {market && destination && <div className="mt-3 border-y border-border py-1.5">
        <MarketBar label={`${origin.icao} supply`} pct={market.supply_pct} detail={`${market.specialist_available_kg.toLocaleString()} kg specialist`} />
        <MarketBar label={`${destination.icao} demand`} pct={market.demand_pct} tone={market.demand_pct >= 0.75 ? "amber" : "primary"} detail={market.selected_match ? `Specialist · +${(market.demand_bonus_pct * 100).toFixed(1)}% bonus` : "No match · 0% bonus"} />
      </div>}
      {selectedCategory && <p className="mt-2 text-xs text-primary">Highest-value load: {selectedCategory.label} · {market?.category_multiplier.toFixed(2)}× base rate</p>}
      {!market && d && (match.length
        ? <p className="mt-2 text-xs text-amber">Industry match: {match.map(c => FREIGHT_CATEGORIES[c].short).join(", ")} · up to +{Math.round(cfg.highDemand * 100)}% cargo rate and a {hours}h Production Boom at {destination?.icao} on arrival.</p>
        : <p className="mt-2 text-xs text-muted-foreground">Regular cargo — any freight is accepted at standard rates.</p>)}
      {market && d && <p className="mt-2 text-xs text-muted-foreground">{match.length ? `Industry match: ${match.map(c => FREIGHT_CATEGORIES[c].short).join(", ")} · Matched delivery starts a ${hours}h Production Boom.` : "No industry match · Universal Air Mail only (1.00× base rate)."}</p>}
      {pct > 0 && <p className="mt-1 readout text-xs text-primary">{market ? `Dynamic specialist bonus: +${(pct * 100).toFixed(1)}% (${pctLabel(market.demand_pct)} demand) · locked at dispatch` : `Cargo bonus on this flight: +${Math.round(pct * 100)}% (locked at dispatch)`}</p>}
      <p className="mt-1 text-[10px] text-muted-foreground">{market ? "Specialist freight loads only on matched routes, then Air Mail tops up the hold. Bonuses apply to specialist cargo only; special missions are excluded." : "Bonuses apply to cargo revenue only; special missions are excluded."}</p>
    </div>
  );
}
