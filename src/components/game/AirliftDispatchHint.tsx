import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { HandHeart } from "lucide-react";
import { airliftBoardQuery, airliftDispatchHint, airliftReason, airliftUnits } from "@/lib/airlift";

type Pt = { icao: string; lat: number; lon: number };

/**
 * CR-49: tells the player before dispatch whether this flight joins the active Airlift. Reads the cached board
 * (5 min, shared with /missions and the dashboard strip); renders nothing for routes that do not touch the zone.
 */
export function AirliftDispatchHint(props: { origin: Pt | null | undefined; destination: Pt | null | undefined; cargoKg: number; passengers: number;
  capacityKg: number; seats: number; ferry: boolean; acars: boolean }) {
  const { data: board } = useQuery(airliftBoardQuery);
  const hint = airliftDispatchHint(board, props.origin, props.destination,
    { cargoKg: props.cargoKg, passengers: props.passengers, capacityKg: props.capacityKg, seats: props.seats }, { ferry: props.ferry, acars: props.acars });
  if (!board || !hint) return null;
  return (
    <div role="status" className={`mt-3 border-l-2 px-3 py-2 text-xs ${hint.state === "enlist" ? "border-amber bg-amber/10 text-amber" : "border-border bg-panel text-muted-foreground"}`}>
      <p className="readout flex items-center gap-1 uppercase"><HandHeart className="h-3.5 w-3.5" aria-hidden="true" />Airlift · {board.title}</p>
      {hint.state === "enlist" ? (
        <p className="mt-1">This flight joins the Airlift automatically at dispatch: about {airliftUnits(hint.credit, board.direction)} toward the goal
          {hint.zone.role === "STRIP" ? ` (forward strip ×${hint.zone.credit_factor})` : ""}{hint.capped ? ", capped at the per-flight share" : ""}.
          Repeated flights from the same region count less. <Link to="/missions" search={{ tab: "AIRLIFT" }} className="underline-offset-2 hover:underline">Airlift details →</Link></p>
      ) : (
        <p className="mt-1">{hint.zone.icao} is an Airlift zone airport, but this flight will not count: {airliftReason(hint.reason)}. It flies as a normal {board.direction === "SUPPLY_KG" ? "freight" : "passenger"} flight.</p>
      )}
    </div>
  );
}
