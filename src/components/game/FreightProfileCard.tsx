import { Package } from "lucide-react";
import { FREIGHT_CATEGORIES, industryMatch, industryProfile, type FreightCategory, type ProfileAirport } from "@/lib/freight-matrix";

const Chip = ({ c, tone }: { c: FreightCategory; tone: "primary" | "muted" | "amber" }) => (
  <span title={`${FREIGHT_CATEGORIES[c].label} · ${FREIGHT_CATEGORIES[c].multiplier.toFixed(2)}×`} className={`readout rounded-sm border px-1.5 py-0.5 text-[10px] ${tone === "amber" ? "border-amber text-amber" : tone === "primary" ? "border-primary text-primary" : "border-border text-muted-foreground"}`}>{FREIGHT_CATEGORIES[c].short}</span>
);

/** CR-18 stage 1: shows industry profiles and Export→Import matches. Informational only — no pricing effect. */
export function FreightProfileCard({ origin, destination }: { origin: ProfileAirport; destination: ProfileAirport | null }) {
  const o = industryProfile(origin);
  const d = destination ? industryProfile(destination) : null;
  const match = d ? industryMatch(o, d) : [];
  return (
    <div className="mb-5 border border-border bg-panel p-3 text-sm">
      <p className="readout mb-2 flex items-center gap-2 text-xs uppercase text-muted-foreground"><Package className="h-3 w-3" />Air freight matrix · preview</p>
      <div className="flex flex-wrap items-center gap-1.5"><span className="readout w-28 text-xs">{origin.icao} exports</span>{o.exports.map(c => <Chip key={c} c={c} tone={match.includes(c) ? "amber" : "primary"} />)}<span className="readout text-[10px] text-muted-foreground">+ Air Mail {o.airMailKg[0]}–{o.airMailKg[1]} kg</span></div>
      {d && destination && <div className="mt-1.5 flex flex-wrap items-center gap-1.5"><span className="readout w-28 text-xs">{destination.icao} demands</span>{d.imports.map(c => <Chip key={c} c={c} tone={match.includes(c) ? "amber" : "muted"} />)}</div>}
      {d && (match.length
        ? <p className="mt-2 text-xs text-amber">Industry match: {match.map(c => FREIGHT_CATEGORIES[c].short).join(", ")} in high demand at {destination?.icao}.</p>
        : <p className="mt-2 text-xs text-muted-foreground">Regular cargo — any freight is accepted at standard rates.</p>)}
      <p className="mt-1 text-[10px] text-muted-foreground">Preview only — bonuses and supply boosts arrive in a later stage.</p>
    </div>
  );
}
