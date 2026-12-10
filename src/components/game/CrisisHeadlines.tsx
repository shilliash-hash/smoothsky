import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Siren } from "lucide-react";
import { crisisHeadlinesQuery, crisisKindLabel } from "@/lib/crisis";

/**
 * CR-47 dashboard news strip: active real-world events with open crisis missions.
 * One RPC (≤ 3 rows), cached 30 min, no polling; renders nothing when there is no active event.
 */
export function CrisisHeadlines() {
  const { data = [] } = useQuery(crisisHeadlinesQuery);
  const items = data.filter((h) => h.open_missions + h.open_relay > 0);
  if (items.length === 0) return null;
  return (
    <section
      aria-label="Live crisis missions"
      className="relative mt-4 border-y border-destructive/50 bg-destructive/10 px-3 py-2"
    >
      <ul className="flex flex-col gap-1">
        {items.map((h) => (
          <li key={h.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            <span className="readout inline-flex items-center gap-1 text-xs uppercase text-destructive">
              <Siren className="h-3.5 w-3.5" aria-hidden="true" />
              Breaking · {crisisKindLabel[h.kind] ?? h.kind}
            </span>
            <span className="min-w-0 truncate">{h.title}</span>
            {h.headline && (
              <span className="readout text-xs text-muted-foreground">{h.headline}</span>
            )}
            <Link
              to="/missions"
              className="readout text-xs text-amber underline-offset-2 hover:underline"
            >
              {h.open_missions > 0
                ? `${h.open_missions} relief mission${h.open_missions === 1 ? "" : "s"}`
                : ""}
              {h.open_missions > 0 && h.open_relay > 0 ? " · " : ""}
              {h.open_relay > 0
                ? `${h.open_relay} relay tranche${h.open_relay === 1 ? "" : "s"}`
                : ""}{" "}
              →
            </Link>
          </li>
        ))}
      </ul>
      <p className="mt-1 text-[10px] text-muted-foreground">
        Event data: USGS, NASA EONET · updated every 6 h
      </p>
    </section>
  );
}
