import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { MapPin, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FidsReadout } from "@/components/game/FidsReadout";
import { InfoHint } from "@/components/game/InfoHint";
import { devLevelLabel, devLevelUpAt, myBaseToday, myBasesDevQuery, type MyBaseDev, type MyBasesDev } from "@/lib/airport-development";
import { HubConnectionsLine } from "@/components/game/ConnectingPassengers";
import { hubBonusLine, hubConnectionsQuery } from "@/lib/hub-connections";

// CR-74: Dashboard Home base. T and ICAO come from caches the Dashboard already holds (company.home_base, basesQuery);
// level, development bar and the airline's daily cap come from ONE read (my_bases_development, <= 3 airports).
type Base = { airport_icao: string; base_type: string; decommission_requested_at: string | null; airport?: { name?: string | null; size?: number | null } | null };
type HomeBase = { icao: string; name: string; city?: string | null; lat: number; lon: number; size?: number | null };
const COOLDOWN_MS = 30_000;

function Bars({ dev, row, compact }: { dev: MyBasesDev; row: MyBaseDev | undefined; compact?: boolean }) {
  const today = myBaseToday(dev, row);
  const atMax = (row?.level ?? 1) >= dev.max_level;
  return (
    <div className={compact ? "min-w-0 flex-1" : ""}>
      {!atMax && !row?.frozen && (
        <div className="text-[11px] text-muted-foreground">
          <div className="flex justify-between"><span>Development</span><b className="readout font-medium text-foreground">{(row?.progress_pct ?? 0) >= 100 ? `Bar full · ${devLevelLabel((row?.level ?? 1) + 1)} at ${devLevelUpAt()}` : `${Math.floor(row?.progress_pct ?? 0)} % to ${devLevelLabel((row?.level ?? 1) + 1)}`}</b></div>
          <div className="mt-1 h-1.5 overflow-hidden rounded bg-muted"><div className="h-full rounded bg-primary" style={{ width: `${Math.min(100, row?.progress_pct ?? 0)}%` }} /></div>
        </div>
      )}
      {atMax && <p className="readout text-[11px] text-muted-foreground">Fully developed</p>}
      {row?.frozen && <p className="readout text-[11px] text-muted-foreground">Development on hold</p>}
      {!atMax && !row?.frozen && (
        <div className="mt-2 text-[11px] text-muted-foreground">
          <div className="flex justify-between"><span>Your airline today</span><b className="readout font-medium text-foreground">{today.used} / {today.cap} %{today.full ? " ✓" : ""}</b></div>
          <div className="mt-1 flex gap-[3px]" aria-hidden="true">{Array.from({ length: 10 }, (_, i) => <i key={i} className={`h-1.5 flex-1 rounded-[2px] ${i < today.segments ? "bg-amber" : "bg-muted"}`} />)}</div>
          <p className="readout mt-1 text-[10px]">{today.full ? "Limit used up until 00:00 UTC" : `Room today: ~${today.pax.toLocaleString()} PAX or ~${today.kg.toLocaleString()} kg`}</p>
        </div>
      )}
    </div>
  );
}

export function HomeBasePanel({ companyId, homeBase, bases, active }: { companyId: string; homeBase: HomeBase | null | undefined; bases: Base[]; active: number }) {
  const q = useQuery(myBasesDevQuery(companyId));
  const hubs = useQuery(hubConnectionsQuery).data; // CR-96: shared 10-min cache
  const bonusLine = (icao: string) => { const line = hubBonusLine(hubs, icao); return line ? <p className="readout mt-1.5 text-[11px] text-primary">{line}</p> : null; };
  const [last, setLast] = useState(0);
  const [, tick] = useState(0);
  useEffect(() => { if (!last) return; const t = setTimeout(() => tick((n) => n + 1), COOLDOWN_MS + 50); return () => clearTimeout(t); }, [last]);
  const dev = q.data ?? null;
  const rowOf = (icao: string) => dev?.airports.find((a) => a.icao === icao);
  const main = bases.find((b) => b.airport_icao === homeBase?.icao);
  const sats = bases.filter((b) => b.base_type === "SATELLITE").slice(0, 2);
  const coolingDown = Date.now() - last < COOLDOWN_MS;
  const hb = homeBase?.icao ?? "";
  const hbRow = rowOf(hb);
  return (
    <div className="instrument dashboard-home-base p-5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs uppercase text-muted-foreground"><MapPin className="h-4 w-4" /> Home base</div>
        <div className="flex items-center gap-1.5">
          {homeBase?.size ? <span className="readout rounded-full border border-amber/45 px-2 py-0.5 text-[10px] text-amber">T{homeBase.size}</span> : null}
          {dev && (
            <>
              <InfoHint label="Airport development">
                <p>T is the airport class. L is its development level, earned by traffic of all airlines (passengers and cargo, departures and landings).</p>
                <p>One airline (all its pilots together) can add at most {dev.cap_pct} % of an airport's bar per UTC day. The day resets at 00:00 UTC.</p>
                <p>Values refresh after your own landing, or with the refresh button.</p>
              </InfoHint>
              <button type="button" aria-label="Refresh development" title="Refresh development" disabled={q.isFetching || coolingDown}
                className="inline-flex h-5 w-5 items-center justify-center rounded-full text-muted-foreground hover:text-foreground disabled:opacity-40"
                onClick={() => { setLast(Date.now()); void q.refetch(); }}>
                <RefreshCw className={`h-3.5 w-3.5 ${q.isFetching ? "animate-spin" : ""}`} />
              </button>
            </>
          )}
        </div>
      </div>
      <div className="mt-2 flex items-end justify-between gap-3">
        <p className="text-2xl text-amber"><FidsReadout value={homeBase?.icao ?? "—"} /></p>
        {dev?.enabled && hbRow && <div className="flex flex-col items-end gap-0.5"><span className="text-[9px] uppercase tracking-wider text-muted-foreground">Airport level</span><span className="text-primary text-sm"><FidsReadout value={devLevelLabel(hbRow.level)} /></span></div>}
      </div>
      <p className="text-sm text-muted-foreground">{homeBase?.name}, {homeBase?.city} · {homeBase?.lat.toFixed(3)}, {homeBase?.lon.toFixed(3)}</p>
      <p className="mt-2 text-xs text-success">{main?.base_type ? `● ${main.base_type} FBO active` : "Home airport · No FBO installed"}</p>
      {dev?.enabled && hbRow && <div className="mt-3"><Bars dev={dev} row={hbRow} />{bonusLine(hb)}</div>}
      {hb && <HubConnectionsLine icao={hb} />}{/* CR-128 */}
      <Button asChild variant="outline" size="sm" className="mt-3"><Link to="/bases">Manage bases · {active} active</Link></Button>

      <div className="mt-4 flex items-center gap-2 text-[10px] uppercase tracking-widest text-muted-foreground"><span className="flex-1 border-t border-border" />Satellite FBOs · {sats.length} / 2<span className="flex-1 border-t border-border" /></div>
      {[0, 1].map((i) => {
        const s = sats[i];
        if (!s) return <div key={i} className="flex items-center gap-3 border-t border-dashed border-border/60 py-2 first:border-t-0"><span className="opacity-40"><FidsReadout value="····" className="text-[15px]" /></span><p className="text-xs text-muted-foreground">Free satellite slot · <Link to="/bases" className="text-primary hover:underline">Open a Satellite FBO →</Link></p></div>;
        const row = rowOf(s.airport_icao);
        return (
          <div key={s.airport_icao} className="grid grid-cols-1 gap-x-3 gap-y-1 border-t border-dashed border-border/60 py-2 first:border-t-0 sm:grid-cols-[auto_1fr]">
            <div className="flex items-center justify-between gap-2"><span className="text-amber"><FidsReadout value={s.airport_icao} className="text-[15px]" /></span>
              <span className="readout text-[11px] text-muted-foreground sm:hidden">{s.airport?.size ? `T${s.airport.size}` : ""}{dev?.enabled && row ? ` · ${devLevelLabel(row.level)}` : ""}</span></div>
            <div className="min-w-0">
              <p className="hidden text-[11px] text-muted-foreground sm:block"><b className="font-medium text-foreground">{s.airport?.name ?? s.airport_icao}</b>{s.airport?.size ? <> · <span className="readout text-amber">T{s.airport.size}</span></> : null}{dev?.enabled && row ? <> · <span className="readout text-primary">{devLevelLabel(row.level)}</span></> : null}{s.decommission_requested_at ? <span className="ml-1.5 rounded bg-destructive/25 px-1 text-[9px] text-destructive">closing</span> : null}</p>
              {s.decommission_requested_at ? <p className="text-[10px] text-destructive sm:hidden">closing</p> : null}
              {dev?.enabled && row && <><Bars dev={dev} row={row} />{bonusLine(s.airport_icao)}</>}
              <HubConnectionsLine icao={s.airport_icao} />
            </div>
          </div>
        );
      })}
    </div>
  );
}
