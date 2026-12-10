import { lazy, Suspense, useMemo } from "react";
import { ClientOnly, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { MapPin, Navigation, Plane, Target } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getMissionPreviewAirports } from "@/lib/missions.functions";
import { findNearestFittingAircraft, type PreviewAircraft } from "@/lib/mission-preview";
import type { CoopBoardRow } from "@/lib/coop";

const MissionPreviewMap = lazy(() => import("./MissionPreviewMap"));

/**
 * CR-32: expandable route preview for one relay contract (current position → final destination).
 * Mounted only when the row is expanded; one airport lookup (same endpoint and cache as mission previews), no polling.
 */
export function RelayPreview({
  row,
  fleet,
  bonus,
}: {
  row: CoopBoardRow;
  fleet: PreviewAircraft[];
  bonus: number;
}) {
  const codes = useMemo(
    () =>
      [
        ...new Set([
          row.current_icao,
          row.final_dest_icao,
          ...fleet.filter((f) => !f.returned_at).map((f) => f.location_icao),
        ]),
      ].sort(),
    [row.current_icao, row.final_dest_icao, fleet],
  );
  const airports = useQuery({
    queryKey: ["mission-preview-airports", codes],
    queryFn: async () => {
      const batches: string[][] = [];
      for (let i = 0; i < codes.length; i += 200) batches.push(codes.slice(i, i + 200));
      return (
        await Promise.all(
          batches.map((batch) => getMissionPreviewAirports({ data: { codes: batch } })),
        )
      ).flat();
    },
    staleTime: 300_000,
    refetchOnWindowFocus: false,
  });
  const now = Date.now();
  const result = useMemo(
    () =>
      findNearestFittingAircraft(
        fleet,
        { category: "RELAY", cargo_kg: row.cargo_kg, origin_icao: row.current_icao },
        airports.data ?? [],
        bonus,
        now,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [fleet, row.cargo_kg, row.current_icao, airports.data, bonus],
  );
  const origin = airports.data?.find((a) => a.icao === row.current_icao);
  const destination = airports.data?.find((a) => a.icao === row.final_dest_icao);
  const nearest = result.nearest;
  const speed = nearest?.aircraft.type?.cruise_kts ?? 0;
  const minutes =
    nearest?.ferryNm != null && speed > 0 ? Math.ceil((nearest.ferryNm / speed) * 60) : null;
  const remaining = Math.round(Number(row.remaining_nm));
  const minLeg = Math.round(Number(row.min_leg_nm));
  const hubMax = Math.max(0, remaining - minLeg);
  const lastLeg = row.legs_left <= 1 || hubMax <= 0;
  const loadingMap = (
    <div className="flex h-[240px] items-center justify-center border border-border text-sm text-muted-foreground">
      Loading route map…
    </div>
  );
  return (
    <div
      id={`relay-preview-${row.id}`}
      className="grid w-full grid-cols-[minmax(0,1.3fr)_minmax(260px,1fr)] gap-5 border-t border-border pb-2 pt-4"
    >
      <div className="min-w-0">
        {airports.isPending ? (
          loadingMap
        ) : airports.isError ? (
          <div
            role="alert"
            className="flex h-[240px] flex-col items-center justify-center gap-3 border border-border text-sm text-destructive"
          >
            Airport details could not be loaded.
            <Button size="sm" variant="outline" onClick={() => void airports.refetch()}>
              Retry
            </Button>
          </div>
        ) : origin && destination ? (
          <ClientOnly fallback={loadingMap}>
            <Suspense fallback={loadingMap}>
              <MissionPreviewMap
                origin={origin}
                destination={destination}
                ferry={nearest?.available && nearest.ferryNm !== 0 ? nearest.airport : null}
              />
            </Suspense>
          </ClientOnly>
        ) : (
          <div className="flex h-[240px] items-center justify-center border border-border text-sm text-muted-foreground">
            Route coordinates unavailable · {row.current_icao} → {row.final_dest_icao}
          </div>
        )}
        <p className="readout mt-2 text-xs text-primary">
          Cargo at {row.current_icao} → {row.final_dest_icao} · {remaining.toLocaleString()} NM to
          go
          {row.origin_icao !== row.current_icao ? (
            <span className="ml-3 text-muted-foreground">picked up at {row.origin_icao}</span>
          ) : null}
          {nearest?.available && (nearest.ferryNm ?? 0) > 0 ? (
            <span className="ml-3 text-amber">Ferry · {Math.round(nearest.ferryNm ?? 0)} NM</span>
          ) : null}
        </p>
      </div>
      <div className="min-w-0 py-1">
        <p className="readout flex items-center gap-2 text-xs uppercase text-muted-foreground">
          <Target className="h-3 w-3" />
          Next leg
        </p>
        <p className="mt-2 text-sm">
          {lastLeg ? (
            <>
              Fly straight to <span className="readout text-primary">{row.final_dest_icao}</span> (
              {remaining.toLocaleString()} NM great-circle).
            </>
          ) : (
            <>
              Pick a hub at most{" "}
              <span className="readout text-primary">{hubMax.toLocaleString()} NM</span> from{" "}
              {row.final_dest_icao} (leg ≥ {minLeg.toLocaleString()} NM closer), or fly straight to
              the destination. Technical stops on the way are fine.
            </>
          )}
        </p>
        <p className="readout mt-4 text-xs uppercase text-muted-foreground">
          Nearest fitting aircraft
        </p>
        {airports.isPending ? (
          <p className="mt-3 text-sm text-muted-foreground">Checking fleet locations…</p>
        ) : !result.capable ? (
          <p className="mt-3 text-sm text-destructive">
            No aircraft in your airline fleet carries {row.cargo_kg.toLocaleString()} kg.
          </p>
        ) : nearest ? (
          <>
            <p className="mt-3 flex items-center gap-2 font-semibold">
              <Plane className="h-4 w-4 shrink-0 text-primary" />
              {nearest.aircraft.registration} · {nearest.aircraft.type?.model}
            </p>
            <p className="mt-2 flex items-center gap-2 text-sm text-muted-foreground">
              <MapPin className="h-4 w-4 shrink-0" />
              Parked at {nearest.aircraft.location_icao}
            </p>
            <p
              className={`readout mt-3 text-sm ${nearest.available ? (nearest.ferryNm === 0 ? "text-primary" : "text-amber") : "text-destructive"}`}
            >
              {!nearest.available
                ? "Matching aircraft unavailable · busy, reserved or under maintenance"
                : nearest.ferryNm === null
                  ? "Ferry distance unavailable"
                  : nearest.ferryNm === 0
                    ? `Ready at ${row.current_icao} · 0 NM ferry`
                    : `Ferry: ${Math.round(nearest.ferryNm).toLocaleString()} NM${minutes !== null ? ` · Est. ${minutes} min airborne` : ""}`}
            </p>
            {nearest.available && nearest.ferryNm !== null && nearest.ferryNm > 0 && (
              <Button asChild size="sm" variant="outline" className="mt-4">
                <Link
                  to="/dispatch"
                  search={{ aircraft: nearest.aircraft.id, destination: row.current_icao }}
                >
                  <Navigation className="h-4 w-4" />
                  Reposition via Dispatch
                </Link>
              </Button>
            )}
          </>
        ) : null}
      </div>
    </div>
  );
}
