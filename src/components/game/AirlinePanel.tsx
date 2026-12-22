import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Eye } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SmoothCoin } from "@/components/game/SmoothCoin";
import { FidsReadout } from "@/components/game/FidsReadout";
import { InfoHint } from "@/components/game/InfoHint";
import { CompanyDossier } from "@/components/game/CompanyDossier";
import { areaLabel, bandLabel, bandTone, companyReputationQuery, reputationBand } from "@/lib/reputation";
import { healthTone, type FinancialHealth } from "@/lib/bases-rules";
import { obligationsCovered } from "@/lib/dashboard-rollup";
import { formatCr } from "@/lib/rules";
import { cn } from "@/lib/utils";
import { isFreelancer } from "@/lib/freelancer";

// CR-75: left Dashboard card. Everything comes from caches the Dashboard already holds (company, bases.health,
// company_reputation) — no new request. The height follows the Home base card (grid stretch), nothing is fixed in px.
const LOW_WEEKS = 4;
const FULL_BAR_WEEKS = 26;

function Meter({ label, value, tone = "bg-primary" }: { label: string; value: number; tone?: string }) {
  const v = Math.max(0, Math.min(100, value));
  return (
    <div className="text-[11px] text-muted-foreground">
      <div className="flex justify-between"><span>{label}</span><b className="readout font-medium text-foreground">{Math.round(value)}</b></div>
      <div className="mb-2 mt-1 h-1.5 overflow-hidden rounded bg-muted"><div className={cn("h-full rounded", tone)} style={{ width: `${v}%` }} /></div>
    </div>
  );
}

export function AirlinePanel({ company, balance, health, onRestructure }: {
  company: { id: string; name: string; icao_code: string };
  balance: number;
  health: FinancialHealth | null | undefined;
  onRestructure: () => void;
}) {
  const [dossier, setDossier] = useState(false);
  const { data: rep } = useQuery(companyReputationQuery(company.id));
  const weeks = health ? obligationsCovered(balance, health.weekly_obligations) : null;
  const score = rep ? Number(rep.score) : null;
  const band = score === null ? null : reputationBand(score);
  const rows: [string, number][] = rep ? [[areaLabel.landing, rep.c_landing], [areaLabel.punctuality, rep.c_punctuality], [areaLabel.reliability, rep.c_reliability], [areaLabel.maintenance, rep.c_mx]] : [];
  return (
    <div className="instrument flex flex-col p-5">
      <p className="text-xs uppercase text-muted-foreground">{isFreelancer(company) ? "Freelancer" : "Airline"}</p>
      <h2 className="mt-1 break-words text-xl font-semibold leading-tight">{company.name}</h2>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <span className="text-2xl text-amber"><FidsReadout value={company.icao_code} /></span>
        <Button variant="outline" size="sm" onClick={() => setDossier(true)}><Eye className="mr-1.5 h-4 w-4" />Airline profile &amp; dossier →</Button>
      </div>
      <CompanyDossier icao={company.icao_code} open={dossier} onOpenChange={setDossier} />

      <div className="mt-4 border-t border-border pt-4">
        <div className="flex items-center gap-2 text-xs uppercase text-muted-foreground"><SmoothCoin className="h-5 w-5 text-xs" /> Balance &amp; liquidity</div>
        <p className="readout mt-2 text-3xl text-primary">{formatCr(balance)}</p>
        {health && (
          <div className="mt-2 space-y-1.5 text-xs text-muted-foreground">
            <p className={`readout ${healthTone[health.status]}`}>● {health.status}</p>
            <div className="flex justify-between"><span>Committed / week</span><b className="readout font-medium text-foreground">{formatCr(health.weekly_obligations)}</b></div>
            {weeks !== null && (
              <div>
                <div className="flex items-center justify-between"><span className="inline-flex items-center gap-1">Obligations covered
                  <InfoHint label="Obligations covered"><p>Balance divided by what you have committed per week (lease payments, FBOs). It does not include fuel, fees or other running costs, so treat it as a lower bound of safety, not as a forecast.</p><p>The bar turns amber under {LOW_WEEKS} weeks.</p></InfoHint></span>
                  <b className="readout font-medium text-foreground">~{weeks.toFixed(1)} weeks</b></div>
                <div className="mt-1 h-1.5 overflow-hidden rounded bg-muted"><div className={cn("h-full rounded", weeks < 1 ? "bg-destructive" : weeks < LOW_WEEKS ? "bg-amber" : "bg-primary")} style={{ width: `${Math.min(100, (weeks / FULL_BAR_WEEKS) * 100)}%` }} /></div>
              </div>
            )}
            {health.next_payment_due && <div className="flex justify-between"><span>Next due</span><b className="readout font-medium text-foreground">{new Date(health.next_payment_due).toLocaleDateString("en-US")}</b></div>}
            {health.debt > 0 && <p className="text-destructive">Outstanding debt {formatCr(health.debt)}</p>}
            {health.status === "INSOLVENT" && !isFreelancer(company) && <Button size="sm" variant="destructive" onClick={onRestructure}>Restructure company</Button>}
          </div>
        )}
      </div>

      <div className="mt-4 border-t border-border pt-4">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1 text-xs uppercase text-muted-foreground">Airline reputation
            <InfoHint label="Airline reputation">
              <p>{rep ? `${rep.counted_flights} rated flights. ` : ""}Starts at 50; ACARS flights move it, cancellations after departure and abandoned diverts lower it. No decay while you are away.</p>
              <p>Effect on new quotes: up to ±5% ticket price and ±8% passenger demand, ±3% cargo rate and ±5% cargo demand at 0 or 100.</p>
            </InfoHint></span>
          {score !== null && band && <span className={cn("readout border px-2 py-0.5 text-[11px] uppercase tracking-wide", bandTone[band])}>{score.toFixed(1)} · {bandLabel[band]}</span>}
        </div>
        <div className="mt-3">
          {rep ? rows.map(([k, v]) => <Meter key={k} label={k} value={Number(v)} />) : <p className="text-xs text-muted-foreground">Reputation appears after your first rated flight.</p>}
        </div>
      </div>
    </div>
  );
}
