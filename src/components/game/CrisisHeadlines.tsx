import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { HandHeart, Siren } from "lucide-react";
import { crisisHeadlinesQuery, crisisKindLabel } from "@/lib/crisis";
import { airliftBoardQuery, airliftProgress, airliftUnits } from "@/lib/airlift";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { AirliftProgressBar } from "@/components/game/AirliftPanel";
import { supplyZonesQuery, zoneImpactLabel, zoneImpactShort } from "@/lib/supply";

/**
 * CR-47 dashboard news strip: active real-world events with open crisis missions.
 * One RPC (≤ 3 rows), cached 30 min, no polling; renders nothing when there is no active event.
 * CR-49: an ACTIVE Airlift adds one line with its progress bar (cached board, 5 min, refreshed by own arrivals).
 * CR-56: each event shows its demand impact (one small cached RPC, 30 min, no polling).
 * CR-106: compact panel beside the page title, one line per event; a click on the event opens its full text.
 * CR-149: from lg up it takes the space the title and the UTC clock leave (at most 56 %), so it never wraps below them.
 */
export function CrisisHeadlines() {
  const { data = [] } = useQuery(crisisHeadlinesQuery);
  const { data: airlift } = useQuery(airliftBoardQuery);
  const { data: supply } = useQuery(supplyZonesQuery);
  const impact = new Map((supply?.zones ?? []).map((z) => [z.id, { full: zoneImpactLabel(z), short: zoneImpactShort(z) }] as const));
  const items = data.filter((h) => h.open_missions + h.open_relay > 0 || !!impact.get(h.id)?.full);
  const lift = airlift && airlift.status === "ACTIVE" ? airlift : null;
  if (items.length === 0 && !lift) return null;
  return (
    <section
      aria-label="Live crisis missions"
      className="relative w-full border border-destructive/50 bg-destructive/10 px-3 py-1.5 backdrop-blur-[3px] lg:w-auto lg:min-w-0 lg:max-w-[56%] lg:flex-1"
    >
      <ul className="flex flex-col gap-0.5">
        {lift && (
          <li className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-sm">
            <span className="readout inline-flex items-center gap-1 text-xs uppercase text-amber">
              <HandHeart className="h-3.5 w-3.5" aria-hidden="true" />
              Airlift · {crisisKindLabel[lift.kind as keyof typeof crisisKindLabel] ?? lift.kind}
            </span>
            <span className="min-w-0 truncate">{lift.title}</span>
            <span className="w-32 shrink-0"><AirliftProgressBar board={lift} compact /></span>
            <Link to="/missions" search={{ tab: "AIRLIFT" }} className="readout text-xs text-amber underline-offset-2 hover:underline">
              {airliftProgress(lift).pct}% · {airliftUnits(lift.delivered, lift.direction)} / {airliftUnits(lift.goal, lift.direction)}
              {lift.goal_reached_at ? " · goal reached" : ""} →
            </Link>
          </li>
        )}
        {items.map((h) => (
          <li key={h.id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-sm sm:flex-nowrap">
            <Popover>
              <PopoverTrigger asChild>
                <button type="button" title="Event details" className="group flex min-w-0 max-w-full items-center gap-2 text-left sm:flex-1">
                  <Siren className="h-3.5 w-3.5 shrink-0 text-destructive" aria-hidden="true" />
                  <span className="readout shrink-0 text-xs uppercase text-destructive">{crisisKindLabel[h.kind] ?? h.kind}</span>
                  <span className="truncate underline-offset-2 group-hover:underline">{h.title}</span>
                </button>
              </PopoverTrigger>
              <PopoverContent align="start" className="w-[min(360px,calc(100vw-2rem))] space-y-1.5 p-4 text-sm">
                <p className="readout text-xs uppercase text-destructive">Breaking · {crisisKindLabel[h.kind] ?? h.kind}</p>
                <p className="font-semibold leading-snug">{h.title}</p>
                {h.headline && <p className="readout text-xs text-muted-foreground">{h.headline}</p>}
                {impact.get(h.id)?.full && <p className="readout text-xs text-amber">Traffic: {impact.get(h.id)?.full}</p>}
              </PopoverContent>
            </Popover>
            {impact.get(h.id)?.short && <span className="readout shrink-0 text-xs text-amber">{impact.get(h.id)?.short}</span>}
            {h.open_missions + h.open_relay > 0 && (
              <Link to="/missions" className="readout shrink-0 text-xs text-amber underline underline-offset-2 hover:text-foreground">
                {[h.open_missions > 0 ? `${h.open_missions} relief` : "", h.open_relay > 0 ? `${h.open_relay} relay` : ""].filter(Boolean).join(" · ")} →
              </Link>
            )}
          </li>
        ))}
      </ul>
      <p className="mt-0.5 text-[10px] text-muted-foreground">
        Event data: USGS, NASA EONET · updated every 6 h
      </p>
    </section>
  );
}
