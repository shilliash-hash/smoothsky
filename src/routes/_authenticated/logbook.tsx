function Logbook() {
  const { companyId } = Route.useLoaderData();
  const { data: company } = useSuspenseQuery(companyQuery);
  const { data: flights } = useSuspenseQuery(logbookQuery(companyId));
  const [aircraftId, setAircraftId] = useState("all");
  const [logLimit, setLogLimit] = useState(20);
  const aircraft = [...new Map(flights.map(f => [f.aircraft_id, { id: f.aircraft_id, registration: f.aircraft?.registration ?? "—", model: f.aircraft?.type?.model ?? "" }])).values()]
    .sort((a, b) => a.registration.localeCompare(b.registration));
  const filtered = flights.filter(f => aircraftId === "all" || f.aircraft_id === aircraftId);

  return <AppShell company={company}>
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div>
        <p className="readout flex items-center gap-2 text-xs uppercase text-amber"><BookOpen className="h-4 w-4" />{company?.icao_code} · {filtered.length.toLocaleString("en-US")} completed flights</p>
        <h1 className="mt-2 text-3xl font-semibold">Flight Logbook</h1>
      </div>
      <Select
        value={aircraftId}
        onValueChange={(value) => {
          setAircraftId(value);
          setLogLimit(20);
        }}
      >
        <SelectTrigger aria-label="Filter logbook by aircraft" className="w-full sm:w-72"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="all">All aircraft</SelectItem>
          {aircraft.map(a => <SelectItem key={a.id} value={a.id}>{a.registration} · {a.model}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
    <div className="mt-6 overflow-x-auto border-y border-border">
      <table className="w-full min-w-[960px] text-left text-sm">
        <thead className="bg-panel text-xs uppercase text-muted-foreground"><tr>
          <th className="p-3">Landing (UTC)</th><th className="p-3">Flight</th><th className="p-3">Aircraft</th><th className="p-3">Route</th><th className="p-3 text-right">Hours</th><th className="p-3 text-right">PAX</th><th className="p-3 text-right">Net (SC)</th><th className="p-3">Debrief</th>
        </tr></thead>
        <tbody>{filtered.slice(0, logLimit).map(f => {
          const result = logbookResult(f);
          return <tr key={f.id} className="border-t border-border">
            <td className="readout whitespace-nowrap p-3 text-muted-foreground">{f.completed_at ? new Date(f.completed_at).toLocaleString("en-GB", { timeZone: "UTC", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "—"}</td>
            <td className="readout p-3 text-amber">{f.flight_number ?? "—"}</td>
            <td className="p-3"><span className="readout">{f.aircraft?.registration ?? "—"}</span><div className="mt-1 text-xs text-muted-foreground">{f.aircraft?.type?.manufacturer} {f.aircraft?.type?.model}</div></td>
            <td className="p-3"><span className="readout whitespace-nowrap">{f.origin_icao} → {f.destination_icao}</span><div className="readout mt-1 text-xs text-muted-foreground">{Number(f.distance_nm).toFixed(1)} NM</div></td>
            <td className="readout p-3 text-right">{result.hours.toFixed(2)}</td>
            <td className="readout p-3 text-right">{f.passengers}</td>
            <td className={`readout whitespace-nowrap p-3 text-right ${result.net === null ? "text-muted-foreground" : result.net >= 0 ? "text-success" : "text-destructive"}`}>{result.net === null ? "—" : `${result.net > 0 ? "+" : ""}${formatCr(result.net)}`}</td>
            <td className="p-3"><FlightDebrief flightNumber={f.flight_number} route={`${f.origin_icao} → ${f.destination_icao}`} settlement={f.settlement} estimate={f.estimate} telemetry={f.telemetry} estimatedMinutes={f.estimated_minutes} divertState={f.divert_state} /></td>
          </tr>;
        })}</tbody>
      </table>
      {filtered.length === 0 && <p className="py-10 text-center text-muted-foreground">{flights.length ? "No completed flights for this aircraft." : "No completed flights yet."}</p>}
    </div>
    {filtered.length > logLimit && (
      <div className="mt-3 flex justify-center">
        <Button variant="outline" size="sm" onClick={() => setLogLimit((prev) => prev + 20)}>
          Show more ({filtered.length - logLimit} remaining)
        </Button>
      </div>
    )}
  </AppShell>;
}
