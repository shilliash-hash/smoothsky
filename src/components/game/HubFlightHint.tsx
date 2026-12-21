import { useQuery } from "@tanstack/react-query";
import { HubConnectionIcon } from "@/components/game/HubConnectionIcon";
import { hubConnectionsQuery, hubFlightHint, pctLabel } from "@/lib/hub-connections";
import { formatCr } from "@/lib/rules";

type Pt = { icao: string; lat: number; lon: number };

/** CR-96: Dispatch line about the hub bonus / Hub Connection premium. Uses the shared 10-min cache; the quote itself is unchanged. */
export function HubFlightHint({ aircraftId, origin, destination, distance, revenue, ferry }: {
  aircraftId: string; origin: Pt | null | undefined; destination: Pt | null | undefined; distance: number; revenue: number; ferry: boolean;
}) {
  const { data: board } = useQuery(hubConnectionsQuery);
  if (!origin) return null;
  const hint = hubFlightHint(board, { aircraftId, origin: origin.icao, destination: destination ?? null, distance, revenue, ferry });
  if (!hint) return null;
  const box = (tone: string, title: string, text: string) => (
    <div role="status" className={`mt-3 border-l-2 px-3 py-2 text-xs ${tone}`}>
      <p className="readout flex items-center gap-1 uppercase"><HubConnectionIcon className="h-3.5 w-3.5" />{title}</p>
      <p className="mt-1">{text}</p>
    </div>
  );
  if (hint.kind === "HUB")
    return box("border-primary bg-primary/5 text-primary", `Hub bonus ${pctLabel(hint.hub.pct)}`,
      `${hint.hub.icao} is level L${hint.hub.level}: about ${formatCr(hint.amount)} is added after landing, on top of this estimate. ACARS only.`);
  const c = hint.connection;
  const title = `Hub Connection ${c.hub_icao} → ${c.dest_icao}`;
  if (hint.state === "NO_PROGRESS")
    return box("border-amber bg-amber/10 text-amber", title, `This flight does not count as a stopover: it has to end at least ${Math.round(c.claim?.min_progress_nm ?? 0)} NM closer to ${c.dest_icao}, with a flight left to get there. It flies as a normal flight.`);
  return box("border-amber bg-amber/10 text-amber", title, hint.state === "FINAL"
    ? `Final flight: about ${formatCr(hint.amount + Number(c.claim?.pending_sc ?? 0))} premium is paid after landing, on top of this estimate. ACARS only.`
    : `Stopover: about ${formatCr(hint.amount)} premium is saved up and paid when you reach ${c.dest_icao}. ACARS only.`);
}
