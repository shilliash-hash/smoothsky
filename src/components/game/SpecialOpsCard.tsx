import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Boxes, X } from "lucide-react";
import { formatCr } from "@/lib/rules";
import { opsShipmentsSummary, specialOpsDetailQuery, timeLeft } from "@/lib/airport-development";

// CR-65: floating card for an Airport Special Op on the radar (beacon or destination click). One RPC on click, cached 5 min.
// CR-107: the button opens this op in the Airport Special Ops tab on /missions; reservation / legs / escrow stay CR-32.
export function SpecialOpsCard({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useQuery(specialOpsDetailQuery(id));
  const op = q.data;
  const s = op ? opsShipmentsSummary(op.contracts) : null;
  return (
    <div
      role="region"
      aria-label="Airport Special Ops"
      className="absolute left-3 top-3 z-[1000] w-[390px] max-w-[calc(100%-4.5rem)] border border-amber bg-panel/95 p-3 shadow-xl backdrop-blur-sm"
      onClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        aria-label="Close Special Ops card"
        className="absolute right-2 top-2 text-muted-foreground hover:text-foreground"
        onClick={onClose}
      >
        <X className="h-4 w-4" />
      </button>
      <p className="readout text-[10px] uppercase tracking-wider text-amber">◉ Airport Special Ops</p>
      {!op ? (
        <p className="mt-2 text-xs text-muted-foreground">
          {q.isError ? "Special Op unavailable." : q.isLoading ? "Loading…" : "This Special Op has ended."}
        </p>
      ) : (
        <>
          <p className="readout mt-1 text-lg font-semibold">
            {op.origin_icao} → {op.dest_icao}
            <span className="ml-2 border border-amber/60 px-1 text-[10px] font-normal text-amber">
              {op.origin_icao} L{op.origin_level}
            </span>
          </p>
          <p className="truncate pr-5 text-xs text-muted-foreground">
            {op.origin_name ?? op.origin_icao} → {op.dest_name ?? op.dest_icao}
          </p>
          <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
            <div>
              <dt className="text-[10px] uppercase tracking-wider text-muted-foreground">Shipments</dt>
              <dd className="readout tabular-nums">
                {s!.open} open · {s!.moving} on the way · {s!.delivered}/{s!.total} delivered
              </dd>
            </div>
            <div>
              <dt className="text-[10px] uppercase tracking-wider text-muted-foreground">Each shipment</dt>
              <dd className="readout tabular-nums">
                {op.cargo_kg.toLocaleString()} kg · {Math.round(op.distance_nm).toLocaleString()} NM
              </dd>
            </div>
            <div>
              <dt className="text-[10px] uppercase tracking-wider text-muted-foreground">Reward per shipment</dt>
              <dd className="readout tabular-nums text-amber">{formatCr(Number(op.reward_each))}</dd>
            </div>
            <div>
              <dt className="text-[10px] uppercase tracking-wider text-muted-foreground">Suits</dt>
              <dd className="readout truncate">
                T{op.tier}
                {op.reference_type ? ` · e.g. ${op.reference_type}` : ""}
              </dd>
            </div>
            <div>
              <dt className="text-[10px] uppercase tracking-wider text-muted-foreground">Runway</dt>
              <dd className="readout tabular-nums">
                {op.min_runway_ft ? `≥ ${op.min_runway_ft.toLocaleString()} ft (reference type)` : "—"}
              </dd>
            </div>
            <div>
              <dt className="text-[10px] uppercase tracking-wider text-muted-foreground">Board</dt>
              <dd className="readout tabular-nums">
                {op.status === "ACTIVE" ? `${timeLeft(op.expires_at)} left` : "closed"}
              </dd>
            </div>
          </dl>
          <p className="mt-2 text-[11px] text-muted-foreground">
            Open to every airline, no delivery deadline, ACARS only. Each shipment is a Relay Freight contract: fly it
            in one go or with stops. Cargo counts towards the development of the airport where it lands.
          </p>
          {s!.open > 0 && op.status === "ACTIVE" && (
            <Link
              to="/missions"
              search={{ tab: "OPS", op: op.id }}
              className="mt-3 inline-flex items-center gap-1 bg-primary px-2 py-1 text-xs font-semibold text-primary-foreground"
            >
              <Boxes className="h-3.5 w-3.5" /> Accept a shipment in Missions
            </Link>
          )}
        </>
      )}
    </div>
  );
}
