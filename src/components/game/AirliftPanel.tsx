import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { HandHeart, Users, Trophy, Timer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { InfoHint } from "@/components/game/InfoHint";
import { formatCr } from "@/lib/rules";
import { crisisKindLabel, type CrisisHeadline } from "@/lib/crisis";
import {
  airliftBoardQuery, airliftContributorsQuery, airliftPayoutPct, airliftProgress, airliftReason, airliftUnits,
  type AirliftBoard, type AirliftRow,
} from "@/lib/airlift";

function left(to: string, now: number) {
  const ms = new Date(to).getTime() - now;
  if (ms <= 0) return "closing";
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  return h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : `${h}h ${String(m).padStart(2, "0")}m`;
}

const kindLabel = (k: string) => crisisKindLabel[k as CrisisHeadline["kind"]] ?? k;
const pct = (v: number) => `${Math.round(v * 100)}%`;

/** Delivered (solid) + in the air (hatched) against the goal; 50 / 75 % bonus thresholds marked. */
export function AirliftProgressBar({ board, compact = false }: { board: Pick<AirliftBoard, "goal" | "delivered" | "reserved">; compact?: boolean }) {
  const p = airliftProgress(board);
  return (
    <div className={`relative w-full overflow-hidden rounded-sm border border-amber/40 bg-background/60 ${compact ? "h-2" : "h-4"}`}
      role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(p.pct, 100)} aria-label="Airlift progress">
      <div className="absolute inset-y-0 left-0 bg-amber" style={{ width: `${p.delivered * 100}%` }} />
      <div className="absolute inset-y-0 bg-amber/35 [background-image:repeating-linear-gradient(45deg,transparent_0_4px,rgba(0,0,0,0.25)_4px_8px)]"
        style={{ left: `${p.delivered * 100}%`, width: `${p.reserved * 100}%` }} />
      {!compact && [0.5, 0.75].map((t) => <div key={t} className="absolute inset-y-0 w-px bg-foreground/40" style={{ left: `${t * 100}%` }} aria-hidden="true" />)}
    </div>
  );
}

/** Supply web: source regions (top 12 by credit) drawn as spokes to the epicentre; zone airports as squares. No map tiles. */
function SupplyWeb({ board }: { board: AirliftBoard }) {
  const pts = [...board.web.map((w) => ({ lat: w.lat, lon: w.lon })), ...board.zone.map((z) => ({ lat: z.lat, lon: z.lon })), { lat: board.epi_lat, lon: board.epi_lon }];
  const k = Math.cos((board.epi_lat * Math.PI) / 180) || 1;
  const xs = pts.map((p) => p.lon * k), ys = pts.map((p) => -p.lat);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const span = Math.max(maxX - minX, maxY - minY, 0.5);
  const W = 220, pad = 14;
  const X = (lon: number) => pad + ((lon * k - minX) / span) * (W - 2 * pad);
  const Y = (lat: number) => pad + ((-lat - minY) / span) * (W - 2 * pad);
  const max = Math.max(1, ...board.web.map((w) => w.units));
  const ex = X(board.epi_lon), ey = Y(board.epi_lat);
  return (
    <figure className="shrink-0">
      <svg viewBox={`0 0 ${W} ${W}`} className="h-44 w-44 rounded-sm border border-border bg-background/40" role="img"
        aria-label={`Supply web: ${board.web.length} source regions`}>
        {board.web.map((w) => (
          <g key={w.icao}>
            <line x1={X(w.lon)} y1={Y(w.lat)} x2={ex} y2={ey} stroke="var(--amber)" strokeOpacity={0.35 + 0.5 * (w.units / max)} strokeWidth={0.8 + 3 * (w.units / max)} />
            <circle cx={X(w.lon)} cy={Y(w.lat)} r={2.5} fill="var(--amber)"><title>{`${w.icao} · ${w.flights} flights · ${airliftUnits(w.units, board.direction)}`}</title></circle>
          </g>
        ))}
        {board.zone.map((z) => <rect key={z.icao} x={X(z.lon) - 3} y={Y(z.lat) - 3} width={6} height={6} fill={z.role === "STRIP" ? "var(--success)" : "var(--primary)"}><title>{`${z.icao} · ${z.role === "STRIP" ? "forward strip" : "gateway"}`}</title></rect>)}
        <circle cx={ex} cy={ey} r={6} fill="none" stroke="var(--destructive)" strokeWidth={2} />
      </svg>
      <figcaption className="mt-1 text-[10px] text-muted-foreground">Supply web · {board.web.length} source region{board.web.length === 1 ? "" : "s"}</figcaption>
    </figure>
  );
}

function RowLine({ r, board }: { r: AirliftRow; board: AirliftBoard }) {
  const tone = r.status === "CREDITED" ? "text-primary" : r.status === "RESERVED" ? "text-amber" : "text-muted-foreground";
  const weight = r.source === "AIRLIFT" && r.status !== "INELIGIBLE" ? ` · weight ${pct(r.decay)}${r.zone_factor > 1 ? ` · strip ×${r.zone_factor}` : ""}` : "";
  const value = r.status === "CREDITED" ? `+${airliftUnits(r.credit, board.direction)}` : r.status === "RESERVED" ? `${airliftUnits(r.reserved, board.direction)} in the air` : airliftReason(r.reason);
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-1.5 text-xs">
      <span className="readout">{r.flight_number ?? "—"} · {r.origin} → {r.dest}{r.source !== "AIRLIFT" ? ` · ${r.source}` : ""}<span className="text-muted-foreground">{weight}</span></span>
      <span className={`readout ${tone}`}>{value}</span>
    </li>
  );
}

function Contributors({ board, open, onOpenChange }: { board: AirliftBoard; open: boolean; onOpenChange: (o: boolean) => void }) {
  const { data, isLoading } = useQuery({ ...airliftContributorsQuery(board.id), enabled: open });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Airlift contributors</DialogTitle>
          <DialogDescription>{board.title} · credit delivered to the zone, top 10 airlines</DialogDescription>
        </DialogHeader>
        {isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : (
          <ol className="divide-y divide-border border-y border-border text-sm">
            {(data?.top ?? []).map((t) => (
              <li key={t.rank} className={`flex items-center justify-between gap-3 py-2 ${t.is_me ? "text-primary" : ""}`}>
                <span className="min-w-0 truncate"><span className="readout mr-2 text-muted-foreground">#{t.rank}</span><span className="readout mr-2">{t.icao_code}</span>{t.name}</span>
                <span className="readout shrink-0 text-xs">{airliftUnits(t.credit, board.direction)} · {t.flights} flt · {t.regions} reg</span>
              </li>
            ))}
            {(data?.top ?? []).length === 0 && <li className="py-3 text-muted-foreground">No deliveries yet.</li>}
          </ol>
        )}
        {data?.me && data.me.rank > 10 && <p className="readout text-xs text-primary">Your airline: #{data.me.rank} · {airliftUnits(data.me.credit, board.direction)} · {data.me.flights} flights</p>}
      </DialogContent>
    </Dialog>
  );
}

/** Quiet state of the Airlift tab: what opens an Airlift and how it pays (default rules; the live ones come with the board). */
function AirliftIdle() {
  return (
    <section aria-label="Disaster relief airlift" className="mt-3 border border-border bg-panel p-4">
      <p className="readout flex items-center gap-2 text-xs uppercase text-muted-foreground"><HandHeart className="h-4 w-4" aria-hidden="true" />Airlift · standing by</p>
      <h2 className="mt-1 text-lg font-semibold">No active airlift</h2>
      <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
        An Airlift opens automatically after a major real-world disaster (USGS / NASA EONET): a strong earthquake or severe storm brings a relief-supply
        airlift into the zone, a large wildfire an evacuation out of it. The whole community works toward one goal for 96 hours; progress, zone airports
        and your deliveries will appear here and on the Dashboard.
      </p>
      <ul className="mt-3 grid gap-x-6 gap-y-1.5 text-xs text-muted-foreground md:grid-cols-2">
        <li><span className="text-foreground">No sign-up:</span> any ACARS flight into (or out of) a zone airport joins at dispatch, from outside the zone and over at least 100 NM.</li>
        <li><span className="text-foreground">Fair share:</span> one flight can reserve at most a quarter of the goal; one open Airlift flight per pilot.</li>
        <li><span className="text-foreground">Supply web:</span> repeated flights from the same region count 100 / 75 / 50 / 25%; fly in from new directions.</li>
        <li><span className="text-foreground">Forward strips:</span> short strips near the epicentre count ×1.5; gateways ×1.</li>
        <li><span className="text-foreground">Bonus:</span> 50 / 75 / 100% of the goal unlock 25 / 50 / 100% of the bonus pool, shared by delivered credit; flying solo earns less.</li>
        <li><span className="text-foreground">Badges:</span> every airline of a successful Airlift gets a badge; the three pilots with most deliveries become Airlift Pioneers.</li>
      </ul>
      <p className="mt-3 text-xs text-muted-foreground">Your normal flight payout is never changed. Relief and relay missions of the same disaster also fill the bar.</p>
    </section>
  );
}

/** CR-49 card on /missions: one cached read (5 min), no polling; the countdown uses the page clock. */
export function AirliftPanel({ now }: { now: number }) {
  const { data: b } = useQuery(airliftBoardQuery);
  const [showTop, setShowTop] = useState(false);
  if (!b || b.status === "HIDDEN") return <AirliftIdle />;
  const supply = b.direction === "SUPPLY_KG";
  const active = b.status === "ACTIVE";
  const progress = b.goal > 0 ? b.delivered / b.goal : 0;
  const unlocked = airliftPayoutPct(progress);
  const r = b.rules;
  const steps = Array.from({ length: Math.max(1, Math.round((100 - r.decay_floor_pct) / r.decay_step_pct) + 1) }, (_, i) => Math.max(r.decay_floor_pct, 100 - i * r.decay_step_pct));
  return (
    <section aria-label="Disaster relief airlift" className="mt-3 border border-amber/50 bg-amber/5 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="readout flex flex-wrap items-center gap-2 text-xs uppercase text-amber">
            <HandHeart className="h-4 w-4" aria-hidden="true" />
            Airlift · {kindLabel(b.kind)} · {supply ? "relief supplies into the zone" : "evacuation out of the zone"}
            <InfoHint label="How the Airlift works">
              <p><span className="text-foreground">No sign-up:</span> every ACARS flight {supply ? "to" : "from"} a zone airport is enlisted automatically at dispatch when it starts {supply ? "" : "and ends "}outside {Math.round(b.zone_radius_nm)} NM of the epicentre, flies at least {Math.round(b.min_nm)} NM and carries at least {supply ? `${Math.round(r.min_load_kg)} kg` : `${Math.round(r.min_load_pax)} PAX`} (or {pct(r.min_load_pct)} of the aircraft capacity). Missions and relay legs keep their own payout.</p>
              <p><span className="text-foreground">Fair share:</span> one flight reserves at most {pct(r.reservation_pct)} of the goal; the rest flies as normal {supply ? "freight" : "passengers"}. One open Airlift flight per pilot. Forward strips count ×{b.zone.find((z) => z.role === "STRIP")?.credit_factor ?? 1.5}.</p>
              <p><span className="text-foreground">Supply web:</span> repeated flights of the same pilot from the same region ({Math.round(r.cluster_nm)} NM) count {steps.map((s) => `${s}`).join(" / ")}%. Fly in from new directions for full weight.</p>
              <p><span className="text-foreground">Bonus:</span> {pct(r.bonus_pool_pct)} of the qualifying flights' payouts form a pool. At the end 50 / 75 / 100% of the goal unlock 25 / 50 / 100% of it, split by delivered credit. A player above {pct(r.solo_free_share)} of the bar gets a smaller share, down to {pct(r.solo_min_factor)} when flying solo.</p>
              <p><span className="text-foreground">Deadline:</span> landings count until the deadline; at {pct(r.extension_min_pct)} progress the Airlift is extended once by {Math.round(r.extension_hours)} h. Success awards a participant badge, the top 3 pilots by flights become Airlift Pioneers.</p>
              <p>Only ACARS flights without review flags, with the full track and an intact load count. Your normal flight payout is never changed.</p>
            </InfoHint>
          </p>
          <h2 className="mt-1 break-words text-lg font-semibold">{b.title}</h2>
          {b.headline && <p className="readout text-xs text-muted-foreground">{b.headline}</p>}
        </div>
        <div className="readout text-right text-xs">
          {active ? (
            <p className="inline-flex items-center gap-1 text-amber"><Timer className="h-3.5 w-3.5" aria-hidden="true" />{b.goal_reached_at ? "Goal reached · last flights landing" : `${left(b.deadline_at, now)} left${b.extended ? " · extended" : ""}`}</p>
          ) : (
            <p className={b.status === "SUCCEEDED" ? "text-success" : b.status === "PARTIAL" ? "text-amber" : "text-destructive"}>
              {b.status === "SUCCEEDED" ? "Airlift succeeded" : b.status === "PARTIAL" ? `Airlift ended · ${Math.round(progress * 100)}% of goal` : "Airlift failed"}
            </p>
          )}
          <p className="mt-1 text-muted-foreground"><Users className="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />{b.pilots} pilots · {b.flights} deliveries</p>
        </div>
      </div>

      <div className="mt-4 flex flex-col gap-4 lg:flex-row">
        <div className="min-w-0 flex-1 space-y-3">
          <AirliftProgressBar board={b} />
          <p className="readout flex flex-wrap gap-x-4 gap-y-1 text-xs">
            <span className="text-amber">{airliftUnits(b.delivered, b.direction)} delivered</span>
            {b.reserved > 0 && <span className="text-muted-foreground">{airliftUnits(b.reserved, b.direction)} in the air</span>}
            <span>goal {airliftUnits(b.goal, b.direction)}</span>
            <span className="text-muted-foreground">bonus pool {active ? "≈ " : ""}{formatCr(active ? b.bonus_pool_estimate : Number(b.bonus_paid ?? 0))}{active ? ` · ${pct(unlocked)} unlocked` : " paid"}</span>
          </p>
          <ul className="flex flex-wrap gap-1.5" aria-label="Zone airports">
            {b.zone.map((z) => (
              <li key={z.icao} title={`${z.name} · ${z.nm} NM from the epicentre${z.runway_ft ? ` · ${z.runway_ft.toLocaleString("en-US")} ft` : ""}`}
                className={`readout rounded-sm border px-1.5 py-0.5 text-[11px] ${z.role === "STRIP" ? "border-success/50 text-success" : "border-primary/50 text-primary"}`}>
                {z.icao} · {z.role === "STRIP" ? `strip ×${z.credit_factor}` : "gateway"}
              </li>
            ))}
          </ul>
          <div className="border-t border-border pt-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="readout text-xs uppercase text-muted-foreground">Your airlift · {b.me.flights} deliveries · {airliftUnits(b.me.credit, b.direction)}{b.me.bonus ? ` · bonus ${formatCr(b.me.bonus)}` : ""}</p>
              <div className="flex flex-wrap gap-1.5">
                {b.me.badges.map((x, i) => <span key={i} className="readout rounded-sm border border-amber/50 bg-amber/10 px-1.5 py-0.5 text-[11px] text-amber">{x.kind === "PIONEER" ? `🛩 Pioneer #${x.rank}` : "🤝 Participant"}</span>)}
                <Button size="sm" variant="outline" onClick={() => setShowTop(true)}><Trophy className="h-4 w-4" />Contributors</Button>
              </div>
            </div>
            {b.me.rows.length > 0 ? <ul className="mt-1 divide-y divide-border">{b.me.rows.map((r2, i) => <RowLine key={i} r={r2} board={b} />)}</ul>
              : active && <p className="mt-1 text-xs text-muted-foreground">Dispatch an ACARS flight {supply ? "into" : "out of"} a zone airport to join.</p>}
          </div>
        </div>
        <SupplyWeb board={b} />
      </div>
      <Contributors board={b} open={showTop} onOpenChange={setShowTop} />
    </section>
  );
}
