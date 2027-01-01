import { Fragment, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ChevronDown, ChevronRight, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { kindLabel, perHour, share, sortPlayers, type PlayerOrder } from "@/lib/admin-economy";
import { ECONOMY_DAYS, getEconomyPlayer, getEconomyReport, type EconomyDays, type EconomyGroup, type EconomyPlayer, type EconomyPlayerPage, type EconomyReport } from "@/lib/admin-economy.functions";
import { displayTerminology } from "@/lib/display-terminology";
import { entryTypeLabel } from "@/lib/ledger-format";

const sc = (n: number | null) => n === null ? "—" : Math.round(n).toLocaleString("en-US");
const tone = (n: number | null) => n !== null && n < 0 ? "text-destructive" : "";
const cache = { staleTime: 15 * 60_000, refetchOnWindowFocus: false, refetchOnReconnect: false, refetchInterval: false } as const;
const VIEWS = [["players", "Players"], ["aircraft", "Aircraft"], ["tiers", "Tiers"], ["kinds", "Flight types"], ["ledger", "Money in and out"]] as const;
type View = (typeof VIEWS)[number][0];
const TABLE = "w-full text-left text-sm [&_td]:pr-4 [&_th]:py-2 [&_th]:pr-4 [&_th]:font-medium [&_th]:align-bottom";

/** CR-145: Admin -> Economy & markets -> Player earnings. Mounted only while the tab is open; one aggregate read per period (docs/sql/0230), staleTime 15 min, no polling. */
export function AdminPlayerEarnings() {
  const load = useServerFn(getEconomyReport);
  const [days, setDays] = useState<EconomyDays>(30);
  const [view, setView] = useState<View>("players");
  const q = useQuery({ queryKey: ["admin-economy", days], queryFn: () => load({ data: { days } }), ...cache });
  const r = q.data;
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
        <h2 className="text-xl font-semibold">Player earnings (CR-145)</h2>
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Period">
          {ECONOMY_DAYS.map(d => <Button key={d} size="sm" variant={days === d ? "default" : "outline"} aria-pressed={days === d} onClick={() => setDays(d)}>{d} days</Button>)}
          <Button size="sm" variant="ghost" disabled={q.isFetching} onClick={() => void q.refetch()}><RefreshCw className={q.isFetching ? "animate-spin" : ""} />Refresh</Button>
        </div>
      </div>
      {q.isError && <p className="mt-4 text-sm text-destructive">{displayTerminology(q.error.message)}</p>}
      {q.isPending && <p className="mt-4 text-sm text-muted-foreground" role="status">Calculating…</p>}
      {r && <>
        <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3 lg:grid-cols-6">
          {([["Flights", sc(r.total.flights)], ["Flight hours", sc(r.total.hours)], ["Revenue, SC", sc(r.total.revenue)], ["Flight profit, SC", sc(r.total.net)],
            ["Profit per hour, SC", sc(perHour(r.total.net, r.total.hours))], ["Flights at a loss", `${r.total.losses} (${share(r.total.losses, r.total.flights) ?? 0}%)`]] as const)
            .map(([label, value]) => <div key={label}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="readout mt-1 text-lg">{value}</dd></div>)}
        </dl>
        <div className="mt-5 flex flex-wrap gap-1" role="group" aria-label="Group by">
          {VIEWS.map(([id, label]) => <Button key={id} size="sm" variant={view === id ? "secondary" : "ghost"} aria-pressed={view === id} onClick={() => setView(id)}>{label}</Button>)}
        </div>
        {view === "players" ? <Players key={days} report={r} days={days} />
          : view === "ledger" ? <Ledger report={r} />
          : <Groups rows={r[view]} view={view} />}
        <p className="mt-4 text-xs text-muted-foreground">
          Flight profit is the settled result of a flight: revenue less fuel, fees, handling, maintenance reserve and lease insurance. Lease, spot rental, FBO, crew pay and bonuses are not part of it; they count in Result. Flights reversed in PIREP review are left out. Calculated {new Date(r.generated_at).toLocaleString("en-US")}.
        </p>
      </>}
    </div>
  );
}

function Groups({ rows, view }: { rows: EconomyGroup[]; view: "aircraft" | "tiers" | "kinds" }) {
  if (rows.length === 0) return <p className="mt-6 text-sm text-muted-foreground">No settled flights in this period.</p>;
  const name = (g: EconomyGroup) => view === "tiers" ? (g.tier === null ? "Unknown" : `Tier ${g.tier}`) : view === "kinds" ? kindLabel(g.id) : g.model ?? "Unknown";
  return (
    <div className="mt-4 overflow-x-auto">
      <table className={`${TABLE} min-w-[860px]`}>
        <thead className="text-muted-foreground"><tr>
          <th className="py-2">{view === "aircraft" ? "Aircraft" : view === "tiers" ? "Tier" : "Flight type"}</th><th>Flights</th><th>Pilots</th><th>Hours</th><th>Revenue, SC</th><th>Fuel share</th><th>Profit, SC</th><th>Profit / hour</th>
          <th title="Half of the flights earn more per hour, half earn less">Median / hour</th><th>At a loss</th>
        </tr></thead>
        <tbody>{rows.map(g => {
          const hourly = perHour(g.net, g.hours), fuel = share(g.fuel, g.revenue);
          return <tr key={g.id} className="border-t border-border">
            <td className="py-3">{name(g)}{view === "aircraft" && <span className="text-muted-foreground"> · {g.tier === null ? "" : `T${g.tier} · `}{g.id}</span>}</td>
            <td className="readout">{g.flights}</td><td className="readout">{g.pilots}</td><td className="readout">{sc(g.hours)}</td><td className="readout">{sc(g.revenue)}</td>
            <td className="readout">{fuel === null ? "—" : `${fuel}%`}</td><td className={`readout ${tone(g.net)}`}>{sc(g.net)}</td>
            <td className={`readout ${tone(hourly)}`}>{sc(hourly)}</td><td className={`readout ${tone(g.median_hour)}`}>{sc(g.median_hour)}</td><td className="readout">{g.losses || "—"}</td>
          </tr>;
        })}</tbody>
      </table>
    </div>
  );
}

function Ledger({ report }: { report: EconomyReport }) {
  const block = (title: string, note: string, operating: boolean) => {
    const rows = report.ledger.filter(e => e.operating === operating);
    return <section className="mt-5">
      <h3 className="font-semibold">{title}: <span className="readout">{sc(rows.reduce((n, e) => n + e.amount, 0))} SC</span></h3>
      <p className="text-xs text-muted-foreground">{note}</p>
      <div className="mt-2 overflow-x-auto"><table className={`${TABLE} min-w-[520px]`}>
        <thead className="text-muted-foreground"><tr><th className="py-2">Entry</th><th>Amount, SC</th><th>Entries</th><th>Players</th></tr></thead>
        <tbody>{rows.map(e => <tr key={e.type} className="border-t border-border"><td className="py-2">{entryTypeLabel(e.type)}</td><td className={`readout ${tone(e.amount)}`}>{sc(e.amount)}</td><td className="readout">{sc(e.entries)}</td><td className="readout">{e.players}</td></tr>)}</tbody>
      </table></div>
    </section>;
  };
  return <>{block("Running the airline", "Company accounts of all players: what flying brings in and what it costs.", true)}{block("Investments and transfers", "Purchases, sales, deposits, grants, stakes and transfers to pilot wallets. Not part of Result.", false)}</>;
}

const ORDERS: [PlayerOrder, string, string | undefined][] = [
  ["flights", "Flights", undefined], ["net", "Flight profit, SC", "Settled result of flights in this player's aircraft"], ["perHour", "Profit / hour", undefined],
  ["result", "Result, SC", "Everything the player earned less running costs: flights, bonuses, crew pay, lease, maintenance, FBO. Without purchases, deposits and grants."], ["balance", "Balance, SC", "Company account now"],
];

function Players({ report, days }: { report: EconomyReport; days: EconomyDays }) {
  const [order, setOrder] = useState<{ by: PlayerOrder; desc: boolean }>({ by: "result", desc: true });
  const [open, setOpen] = useState<string | null>(null);
  if (report.players.length === 0) return <p className="mt-6 text-sm text-muted-foreground">No player activity in this period.</p>;
  return (
    <div className="mt-4 overflow-x-auto">
      <table className={`${TABLE} min-w-[860px]`}>
        <thead className="text-muted-foreground"><tr><th className="py-2">Player</th>
          {ORDERS.map(([by, label, hint]) => <th key={by} title={hint} aria-sort={order.by === by ? (order.desc ? "descending" : "ascending") : "none"}>
            <button type="button" className={`hover:text-foreground ${order.by === by ? "text-foreground" : ""}`} onClick={() => setOrder(o => ({ by, desc: o.by === by ? !o.desc : true }))}>{label}{order.by === by ? (order.desc ? " ↓" : " ↑") : ""}</button>
          </th>)}
        </tr></thead>
        <tbody>{sortPlayers(report.players, order.by, order.desc).map(p => {
          const hourly = perHour(p.net, p.hours), expanded = open === p.user_id;
          return <Fragment key={p.user_id}>
            <tr className="border-t border-border">
              <td className="py-3"><button type="button" className="flex items-center gap-1.5 text-left hover:text-primary" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : p.user_id)}>
                {expanded ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}
                <span>{p.name}<span className="text-muted-foreground"> · {p.company ? `${p.company === p.name ? "" : `${p.company} `}${p.type === "FREELANCER" ? "(freelancer)" : p.icao_code ?? ""}` : "contract pilot"}</span></span>
              </button></td>
              <td className="readout">{p.flights}{p.for_others > 0 && <span className="text-muted-foreground"> + {p.for_others} for others</span>}</td>
              <td className={`readout ${tone(p.net)}`}>{sc(p.net)}</td><td className={`readout ${tone(hourly)}`}>{sc(hourly)}</td>
              <td className={`readout ${tone(p.result)}`}>{sc(p.result)}</td><td className={`readout ${tone(p.balance)}`}>{sc(p.balance)}</td>
            </tr>
            {expanded && <tr><td colSpan={6} className="pb-5 pl-6"><PlayerDetail player={p} days={days} /></td></tr>}
          </Fragment>;
        })}</tbody>
      </table>
      {report.players_total > report.players.length && <p className="mt-3 text-xs text-muted-foreground">Showing the {report.players.length} most active of {report.players_total} players.</p>}
    </div>
  );
}

function PlayerDetail({ player, days }: { player: EconomyPlayer; days: EconomyDays }) {
  const load = useServerFn(getEconomyPlayer);
  const q = useInfiniteQuery({
    queryKey: ["admin-economy-player", player.user_id, days],
    initialPageParam: null as { at: string; id: string } | null,
    queryFn: ({ pageParam }) => load({ data: { userId: player.user_id, days, beforeAt: pageParam?.at ?? null, beforeId: pageParam?.id ?? null } }),
    getNextPageParam: (last: EconomyPlayerPage) => { const tail = last.flights[last.flights.length - 1]; return last.has_more && tail ? { at: tail.completed_at, id: tail.id } : undefined; },
    ...cache,
  });
  if (q.isPending) return <p className="text-sm text-muted-foreground" role="status">Loading…</p>;
  if (q.isError) return <p className="text-sm text-destructive">{displayTerminology(q.error.message)}</p>;
  const ledger = q.data.pages[0]?.ledger ?? [], flights = q.data.pages.flatMap(p => p.flights);
  const list = (operating: boolean) => ledger.filter(e => e.operating === operating).map(e =>
    <li key={e.source + e.type} className="flex justify-between gap-4 border-t border-border py-1"><span>{entryTypeLabel(e.type)}{e.source === "WALLET" && <span className="text-muted-foreground"> (pilot wallet)</span>}</span><span className={`readout ${tone(e.amount)}`}>{sc(e.amount)}</span></li>);
  return <div className="text-sm">
    <div className="grid gap-x-10 gap-y-4 md:grid-cols-2">
      <div><h4 className="mb-1 font-medium">Counted in Result</h4><ul>{list(true)}</ul></div>
      <div><h4 className="mb-1 font-medium">Investments and transfers</h4><ul>{list(false)}</ul></div>
    </div>
    {flights.length > 0 && <table className={`${TABLE} mt-5`}>
      <thead className="text-muted-foreground"><tr><th className="py-2">Flight</th><th>Date</th><th>Aircraft</th><th>Type</th><th>Distance, hours</th><th>Revenue</th><th>Fuel</th><th>Profit</th><th>Per hour</th></tr></thead>
      <tbody>{flights.map(f => { const hourly = perHour(f.net, f.hours); return <tr key={f.id} className="border-t border-border">
        <td className="py-2">{f.flight_number ?? "—"} <span className="text-muted-foreground">{f.origin} → {f.destination}{f.for_company ? ` · for ${f.for_company}` : f.hired_pilot ? " · hired pilot" : ""}</span></td>
        <td className="whitespace-nowrap">{new Date(f.completed_at).toLocaleDateString("en-US")}</td>
        <td className="whitespace-nowrap">{f.aircraft ?? "—"}{f.ownership === "RENTAL" && <span className="text-muted-foreground"> rental</span>}</td><td>{kindLabel(f.kind)}</td>
        <td className="readout whitespace-nowrap">{sc(f.distance_nm)} NM, {f.hours.toFixed(1)} h</td><td className="readout">{sc(f.revenue)}</td><td className="readout">{sc(f.fuel)}</td>
        <td className={`readout ${tone(f.net)}`}>{sc(f.net)}</td><td className={`readout ${tone(hourly)}`}>{sc(hourly)}</td></tr>; })}</tbody>
    </table>}
    {q.hasNextPage && <Button className="mt-3" size="sm" variant="outline" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>Load more flights</Button>}
  </div>;
}
