import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Check, Navigation } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { operationalBoardQuery } from "@/lib/game";
import { readDivertState } from "@/lib/divert";
import { dashboardRefreshKeys, newlyArrivedFlights, type OperationSnapshot } from "@/lib/dashboard-operations";
import { landingNote, pilotCareerQuery } from "@/lib/career";

export function DashboardFlightSync({ companyId }: { companyId: string }) {
  const qc = useQueryClient();
  const { data, dataUpdatedAt } = useQuery(operationalBoardQuery(companyId));
  const observed = useRef(new Map<string, string>());
  const lastRefresh = useRef(0);
  const [arrival, setArrival] = useState<OperationSnapshot | null>(null);
  useEffect(() => {
    if (!data || lastRefresh.current === dataUpdatedAt) return;
    const wasFirst = lastRefresh.current === 0;
    lastRefresh.current = dataUpdatedAt;
    const firstSync = wasFirst;
    const changed = [...data.active, ...data.recent].some(f => observed.current.get(f.id) !== f.status);
    for (const f of newlyArrivedFlights(observed.current, data.recent)) {
      setArrival(f);
      const message = `Flight ${f.flight_number ?? "—"} arrived at ${f.destination_icao} · Settlement complete`;
      const id = toast.success(message);
      // docs/sql/0128: one ~0.4 KB career read per observed arrival (event-driven, never polled); the board query stays unchanged.
      void qc.fetchQuery({ ...pilotCareerQuery, staleTime: 0 })
        .then(career => { const note = landingNote(career, f.id); if (note) toast.success(`${message} · ${note}`, { id }); })
        .catch(() => undefined);
    }
    for (const f of [...data.active, ...data.recent]) observed.current.set(f.id, f.status);
    // Financial/fleet caches refresh once on mount (catching arrivals before this visit) and
    // afterwards only when a flight status changes. Never invalidate the poll itself.
    if (!firstSync && !changed) return;
    for (const queryKey of dashboardRefreshKeys(companyId)) void qc.invalidateQueries({ queryKey });
  }, [companyId, data, dataUpdatedAt, qc]);

  const diverted = data?.active.filter(f => f.status === "DIVERTED") ?? [];
  return <div className="relative mt-4 space-y-2 empty:hidden">
    {diverted.map(f => <section key={f.id} aria-label={`Diverted flight ${f.flight_number ?? "—"}`} className="flex flex-wrap items-center justify-between gap-3 border-l-2 border-amber bg-panel px-4 py-3">
      <div className="min-w-0"><p className="readout break-words text-sm text-amber">{f.flight_number ?? "—"} · DIVERTED to {readDivertState(f.divert_state)?.airport ?? f.origin_icao}</p>
        <p className="mt-1 text-xs text-muted-foreground">Passengers and cargo on hold · Continue to {f.destination_icao} or abandon the contract.</p></div>
      <Button asChild size="sm" variant="outline"><Link to="/dispatch" search={{ aircraft: f.aircraft_id }} hash={`flight-${f.id}`}><Navigation className="h-4 w-4" />Continue / Abandon in Dispatch</Link></Button>
    </section>)}
    {arrival && <section role="status" className="flex flex-wrap items-center justify-between gap-3 border-l-2 border-success bg-panel px-4 py-3">
      <p className="readout flex min-w-0 items-center gap-2 text-sm text-success"><Check className="h-4 w-4 shrink-0" /><span>{arrival.flight_number ?? "—"} · ARRIVED at {arrival.destination_icao} · Settlement complete</span></p>
      <Button asChild size="sm" variant="outline"><Link to="/logbook">Flight logbook</Link></Button>
    </section>}
  </div>;
}