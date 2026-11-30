import { useQuery } from "@tanstack/react-query";
import { Package } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { economyQuery } from "@/lib/game";
import { FREIGHT_CATEGORIES, freightBonusPct, industryMatch, industryProfile, type FreightCategory, type ProfileAirport } from "@/lib/freight-matrix";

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

/** CR-18 stage 2: industry profiles, match bonus and Production Boom. Final bonus is frozen by the server at dispatch. */
export function FreightProfileCard({ origin, destination }: { origin: ProfileAirport; destination: ProfileAirport | null }) {
  const { data: eco } = useQuery(economyQuery);
  const { data: booms = [] } = useQuery(boomsQuery);
  const o = industryProfile(origin);
  const d = destination ? industryProfile(destination) : null;
  const match = d ? industryMatch(o, d) : [];
  const cfg = { highDemand: num(eco?.["freight_high_demand_bonus"], 0.2), boomRate: num(eco?.["freight_boom_rate_bonus"], 0.25), maxMultiplier: num(eco?.["freight_max_multiplier"], 1.5) };
  const originBoom = booms.find(b => b.airport_icao === origin.icao);
  const destBoom = destination ? booms.find(b => b.airport_icao === destination.icao) : undefined;
  const pct = freightBonusPct(match.length > 0, !!originBoom, cfg);
  const hours = num(eco?.["freight_boom_duration_hours"], 48);
  return (
    <div className="mb-5 border border-border bg-panel p-3 text-sm">
      <p className="readout mb-2 flex items-center gap-2 text-xs uppercase text-muted-foreground"><Package className="h-3 w-3" />Air freight matrix</p>
      {originBoom && <p className="mb-2 rounded-sm border border-amber px-2 py-1 text-xs text-amber">BOOM ACTIVE at {origin.icao}: +{Math.round(cfg.boomRate * 100)}% on outbound freight · {hoursLeft(originBoom.expires_at)}h left</p>}
      <div className="flex flex-wrap items-center gap-1.5"><span className="readout w-28 text-xs">{origin.icao} exports</span>{o.exports.map(c => <Chip key={c} c={c} tone={match.includes(c) ? "amber" : "primary"} />)}<span className="readout text-[10px] text-muted-foreground">+ Air Mail {o.airMailKg[0]}–{o.airMailKg[1]} kg</span></div>
      {d && destination && <div className="mt-1.5 flex flex-wrap items-center gap-1.5"><span className="readout w-28 text-xs">{destination.icao} demands</span>{d.imports.map(c => <Chip key={c} c={c} tone={match.includes(c) ? "amber" : "muted"} />)}{destBoom && <span className="readout text-[10px] text-amber">boom {hoursLeft(destBoom.expires_at)}h</span>}</div>}
      {d && (match.length
        ? <p className="mt-2 text-xs text-amber">Industry match: {match.map(c => FREIGHT_CATEGORIES[c].short).join(", ")} · +{Math.round(cfg.highDemand * 100)}% cargo rate and a {hours}h Production Boom at {destination?.icao} on arrival.</p>
        : <p className="mt-2 text-xs text-muted-foreground">Regular cargo — any freight is accepted at standard rates.</p>)}
      {pct > 0 && <p className="mt-1 readout text-xs text-primary">Cargo bonus on this flight: +{Math.round(pct * 100)}% (locked at dispatch)</p>}
      <p className="mt-1 text-[10px] text-muted-foreground">Bonuses apply to cargo revenue only; special missions are excluded.</p>
    </div>
  );
}
