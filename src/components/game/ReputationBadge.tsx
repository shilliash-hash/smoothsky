import { useQuery } from "@tanstack/react-query";
import { InfoHint } from "@/components/game/InfoHint";
import { areaLabel, bandLabel, bandTone, companyReputationQuery, multiplierLabel, reputationBand, type PublicReputation, type QuoteReputation } from "@/lib/reputation";
import { cn } from "@/lib/utils";

/** Dispatch: the multipliers frozen into this quote. */
export function QuoteReputationBadge({ reputation }: { reputation: QuoteReputation }) {
  const band = reputationBand(Number(reputation.score));
  const label = reputation.applied
    ? `Reputation ${Math.round(Number(reputation.score))} · ${multiplierLabel(reputation.fare_mult)} fare`
    : `Reputation ${Math.round(Number(reputation.score))} · ${reputation.excluded === "MISSION" ? "fixed mission pay" : "off"}`;
  return (
    <span className="inline-flex items-center gap-0.5">
      <span className={cn("readout inline-flex items-center border px-2 py-0.5 text-[10px] uppercase tracking-wide", bandTone[band])}>{label}</span>
      <InfoHint label={`Airline reputation · ${bandLabel[band]}`}>
        {reputation.applied ? <>
          <p>Ticket price {multiplierLabel(reputation.fare_mult)} · passenger demand {multiplierLabel(reputation.load_mult)}.</p>
          <p>Cargo rate {multiplierLabel(reputation.cargo_rate_mult)} · cargo demand {multiplierLabel(reputation.cargo_load_mult)}.</p>
          <p>A good rating never adds seats or cargo beyond the aircraft, the airport stock or full demand; it softens corridor saturation and small-airport demand. A poor rating always costs demand.</p>
        </> : <p>{reputation.excluded === "MISSION" ? "Missions pay a fixed reward, so reputation does not change this quote. The flight still counts towards your rating." : "Reputation effects are switched off."}</p>}
        <p>Frozen at dispatch. Rating moves after each flight: landing, punctuality, completion and maintenance state.</p>
      </InfoHint>
    </span>
  );
}

/** Dashboard heading: the airline's own rating with numeric components (owner only). */
export function CompanyReputationBadge({ companyId }: { companyId: string }) {
  const { data } = useQuery(companyReputationQuery(companyId));
  if (!data) return null;
  const score = Number(data.score);
  const band = reputationBand(score);
  const rows: [string, number][] = [[areaLabel.landing, data.c_landing], [areaLabel.punctuality, data.c_punctuality], [areaLabel.reliability, data.c_reliability], [areaLabel.maintenance, data.c_mx]];
  return (
    <span className="inline-flex items-center gap-1">
      <span className={cn("readout inline-flex items-center border px-2 py-1 text-xs uppercase tracking-wide", bandTone[band])}>Reputation {score.toFixed(1)} · {bandLabel[band]}</span>
      <InfoHint label="Airline reputation">
        <p>{data.counted_flights} rated flights. Starts at 50; ACARS flights move it, cancellations after departure and abandoned diverts lower it. No decay while you are away.</p>
        <dl className="readout space-y-1">
          {rows.map(([k, v]) => <div key={k} className="flex justify-between gap-4"><dt>{k}</dt><dd>{Number(v).toFixed(1)}</dd></div>)}
        </dl>
        <p>Effect on new quotes: up to ±5% ticket price and ±8% passenger demand, ±3% cargo rate and ±5% cargo demand at 0 or 100.</p>
      </InfoHint>
    </span>
  );
}

/** Dossier: public score, band and area bands (no component numbers — D7). */
export function PublicReputationPanel({ reputation }: { reputation: PublicReputation }) {
  return (
    <div className="border-t border-border pt-3">
      <p className="text-xs uppercase text-muted-foreground">Airline reputation</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <span className={cn("readout inline-flex items-center border px-2 py-0.5 text-xs uppercase", bandTone[reputation.band])}>
          {reputation.provisional ? "New airline" : `${reputation.score} · ${bandLabel[reputation.band]}`}
        </span>
        {!reputation.provisional && (Object.keys(areaLabel) as (keyof typeof areaLabel)[]).map(k =>
          <span key={k} className={cn("readout inline-flex items-center border px-2 py-0.5 text-[10px] uppercase", bandTone[reputation.areas[k]])}>{areaLabel[k]} · {bandLabel[reputation.areas[k]]}</span>)}
      </div>
    </div>
  );
}
