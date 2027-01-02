import { Fragment, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, Factory, Package, PlaneTakeoff, RefreshCw, Search, Warehouse as WarehouseIcon, Info } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { displayTerminology } from "@/lib/display-terminology";
import { formatCr } from "@/lib/rules";
import { fuelErrorHint, maxFuelWithoutMarketCargo, NO_FUEL_CHOICE, tankWithTarget, type FuelChoice } from "@/lib/mission-fuel";
import { MissionFuelPanel } from "./MissionFuelPanel";
import { routeBetween, routePledgesQuery, type ScheduledRoute } from "@/lib/route-pledges";
import type { FreightCategory } from "@/lib/freight-matrix";
import {
  WAREHOUSE_KEY, arrivingRows, categoryLabel, categoryShort, checkMessage, cleanIcao, dispatchShipment, factoryFee, hasGoods, kgLabel, loadLines, orderRoom, pct, placeFactoryOrder, quoteShipment, shelfLabel, stockRows, timeLeft, validIcao,
  warehouseCheckQuery, warehouseDestinationsQuery, warehouseQuery, type ShipmentQuote, type WarehouseBoard, type WarehouseDestination, type WarehouseHub,
} from "@/lib/warehouse";

const kgFmt = (n: number) => Math.round(n).toLocaleString("en-GB").replace(/,/g, " ");

/** CR-101: warehouses at your FBOs (/bases). Hidden unless the feature is on and the company is an airline. */
export function CommodityWarehouses() {
  const { data: board } = useQuery(warehouseQuery);
  const [open, setOpen] = useState<string | null>(null);
  if (!board?.enabled || !board.eligible || board.hubs.length === 0 || !board.rules) return null;
  const hub = board.hubs.find(h => h.icao === open) ?? null;
  return <section className="mt-8" aria-labelledby="commodity-warehouses">
    <p className="readout text-xs uppercase text-amber">Cargo · Production boom</p>
    <h2 id="commodity-warehouses" className="mt-1 text-2xl font-semibold">Commodity warehouses</h2>
    <p className="mt-1 max-w-2xl text-sm text-muted-foreground">During a production boom at your hub you can order goods straight from the local factories and keep them in your own warehouse. Each lot keeps a locked bonus of {pct(board.rules.locked_pct)}; you get the live market rate when it is higher. Needs the warehouse module at your FBO{board.rules.min_level > 1 ? ` and airport level L${board.rules.min_level}` : ""}; every airport level adds {kgFmt(board.rules.capacity_kg)} kg of space.</p>
    <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {board.hubs.map(h => <div key={h.icao} className="instrument p-4">
        <div className="flex items-baseline justify-between"><span className="readout text-lg font-semibold">{h.icao}</span><span className="readout text-[11px] uppercase text-muted-foreground">{h.base_type === "MAIN" ? "Main hub" : "Satellite"} · L{h.level}</span></div>
        {h.eligible || hasGoods(h) ? <>
          <div className="mt-2 h-2 rounded-sm bg-secondary" aria-hidden><div className="h-2 rounded-sm bg-primary" style={{ width: `${Math.min(100, h.capacity ? ((h.stored + h.reserved) / h.capacity) * 100 : 0)}%` }} /></div>
          <p className="mt-2 text-sm text-muted-foreground">{kgFmt(h.stored + h.reserved)} of {kgFmt(h.capacity)} kg{h.incoming > 0 ? ` · ${kgFmt(h.incoming)} kg arriving` : ""}</p>
          <p className={`mt-1 text-xs ${h.boom?.active ? "text-amber" : "text-muted-foreground"}`}>{h.boom?.active ? `Production boom active, ends ${timeLeft(h.boom.expires_at, Date.now())}` : h.boom ? "Production boom building" : "No production boom now"}</p>
          <Button size="sm" variant="outline" className="mt-3" onClick={() => setOpen(h.icao)}><WarehouseIcon className="h-4 w-4" />Open warehouse</Button>
        </> : <p className="mt-2 text-sm text-muted-foreground">{h.installed === false
          ? `No warehouse here yet. Build it on the ${h.icao} card above${board.rules!.setup_sc != null ? ` for ${formatCr(board.rules!.setup_sc)}` : ""}.`
          : `Airport level L${board.rules!.min_level} is needed for a warehouse here.`}</p>}
      </div>)}
    </div>
    <WarehouseDialog hub={hub} board={board} onClose={() => setOpen(null)} />
  </section>;
}

function WarehouseDialog({ hub, board, onClose }: { hub: WarehouseHub | null; board: WarehouseBoard; onClose: () => void }) {
  const qc = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => {
    setRefreshing(true);
    try { await qc.invalidateQueries({ queryKey: WAREHOUSE_KEY }); } finally { setRefreshing(false); }
  };
  return <Dialog open={!!hub} onOpenChange={o => { if (!o) onClose(); }}>
    <DialogContent className="max-h-[90vh] max-w-4xl overflow-y-auto">
      {hub && <>
        <div className="flex flex-wrap items-start justify-between gap-3 pr-6">
          <div>
            <p className="readout text-xs uppercase text-amber">{hub.icao} · {hub.base_type === "MAIN" ? "Main hub" : "Satellite"} · Airport L{hub.level}</p>
            <DialogTitle className="mt-1 text-2xl">Commodity warehouse</DialogTitle>
            <DialogDescription className="mt-1 max-w-2xl">Goods ordered from local factories during a production boom. Each lot keeps a locked bonus of {pct(board.rules!.locked_pct)}; you get the live market rate when it is higher.</DialogDescription>
          </div>
          <Button size="sm" variant="ghost" disabled={refreshing} onClick={refresh} title="Tranches arrive every few hours; refresh to see the latest"><RefreshCw className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} />Refresh</Button>
        </div>
        <StockTable hub={hub} />
        <FactoryDeal hub={hub} board={board} />
        <Destinations hub={hub} shipping={!!board.shipping && !!board.mixed} />
      </>}
    </DialogContent>
  </Dialog>;
}

function StockTable({ hub }: { hub: WarehouseHub }) {
  const now = Date.now();
  const stock = stockRows(hub.lots, now);
  const gone = hub.lots.filter(l => l.status === "EXPIRED" || Date.parse(l.expires_at) <= now).filter(l => l.kg_expired > 0 || l.kg_left > 0);
  const arriving = arrivingRows(hub.orders);
  return <section className="instrument mt-4 overflow-hidden">
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3"><h3 className="font-semibold">In stock</h3><p className="text-xs text-muted-foreground">Deliveries of the same goods are added up. The oldest ships first; expired goods are lost.</p></div>
    <div className="overflow-x-auto"><table className="w-full text-sm">
      <thead><tr className="readout text-left text-[11px] uppercase text-muted-foreground"><th className="px-4 py-2">Category</th><th className="px-4 py-2 text-right">kg</th><th className="px-4 py-2 text-right">Locked bonus</th><th className="px-4 py-2">Expires</th></tr></thead>
      <tbody>
        {stock.length === 0 && <tr><td colSpan={4} className="px-4 py-6 text-center text-muted-foreground">The warehouse is empty.</td></tr>}
        {stock.map(r => <tr key={r.key} className="border-t border-border">
          <td className="px-4 py-2">{categoryLabel(r.category)}</td>
          <td className="readout px-4 py-2 text-right">{kgFmt(r.kg)}{r.reserved > 0 && <span className="text-muted-foreground"> + {kgFmt(r.reserved)} on board</span>}</td>
          <td className="readout px-4 py-2 text-right text-primary">+{pct(r.locked_pct)}</td>
          <td className="px-4 py-2"><span className={Date.parse(r.firstAt) - now < 24 * 3_600_000 ? "text-amber" : ""}>{r.lots > 1 ? `first ${kgFmt(r.firstKg)} kg ` : ""}{timeLeft(r.firstAt, now)}</span>{r.lots > 1 && <span className="block text-xs text-muted-foreground">{r.lots} deliveries, last {timeLeft(r.lastAt, now)}</span>}</td>
        </tr>)}
        {arriving.map(r => <tr key={r.category} className="border-t border-border text-muted-foreground">
          <td className="px-4 py-2">{categoryLabel(r.category)}</td>
          <td className="readout px-4 py-2 text-right">{kgFmt(r.kg)}</td>
          <td className="px-4 py-2 text-right">arriving</td>
          <td className="px-4 py-2">{r.left} {r.left === 1 ? "delivery" : "deliveries"} left · next {timeLeft(r.nextAt, now).replace("expired", "at the next update")}</td>
        </tr>)}
        {(hub.shipments ?? []).filter(x => x.status === "IN_FLIGHT").map(x => <tr key={x.id} className="border-t border-border text-muted-foreground">
          <td className="px-4 py-2">{x.lines?.length ? x.lines.map(l => categoryShort(l.category)).join(", ") : categoryLabel(x.category)}</td><td className="readout px-4 py-2 text-right">{kgFmt(x.kg)}</td><td className="px-4 py-2 text-right">on board</td><td className="px-4 py-2">flying to {x.destination}</td>
        </tr>)}
        {gone.slice(0, 5).map(l => <tr key={l.id} className="border-t border-border text-muted-foreground line-through decoration-destructive/60">
          <td className="px-4 py-2">{categoryLabel(l.category)}</td><td className="readout px-4 py-2 text-right">{kgFmt(l.kg_expired || l.kg_left)}</td><td className="px-4 py-2 text-right">—</td><td className="px-4 py-2 text-destructive no-underline">expired</td>
        </tr>)}
      </tbody>
      <tfoot><tr className="border-t border-border"><td className="px-4 py-2 font-semibold">Total</td><td className="readout px-4 py-2 text-right font-semibold" colSpan={3}>{kgFmt(hub.stored + hub.reserved)} of {kgFmt(hub.capacity)} kg (L{hub.level}){hub.incoming > 0 ? ` · ${kgFmt(hub.incoming)} kg arriving` : ""}</td></tr></tfoot>
    </table></div>
  </section>;
}

function FactoryDeal({ hub, board }: { hub: WarehouseHub; board: WarehouseBoard }) {
  const qc = useQueryClient();
  const rules = board.rules!;
  const storable = hub.exports.filter(c => (board.categories?.[c]?.shelf_h ?? 0) > 0);
  const [cat, setCat] = useState<FreightCategory | "">("");
  const [kg, setKg] = useState("");
  const [busy, setBusy] = useState(false);
  const category = (storable.includes(cat as FreightCategory) ? cat : storable[0]) as FreightCategory | undefined;
  const room = orderRoom(hub, rules);
  const n = Number(kg);
  const valid = !!category && Number.isInteger(n) && n >= 1 && n <= room && hub.eligible && hub.boom?.active && !hub.closing;
  const fee = category ? factoryFee(rules, board.categories?.[category]?.multiplier ?? 1, n || 0) : 0;
  const shelf = category ? board.categories?.[category]?.shelf_h ?? 0 : 0;
  const submit = async () => {
    if (!valid || !category) return;
    setBusy(true);
    try {
      const r = await placeFactoryOrder(hub.icao, category, n);
      await qc.invalidateQueries({ queryKey: WAREHOUSE_KEY });
      toast.success(`Factory order placed: ${kgFmt(n)} kg in ${r.tranches} tranches, fee ${formatCr(r.fee)}`);
      setKg("");
    } catch (e) { toast.error(e instanceof Error ? displayTerminology(e.message) : "Something went wrong"); }
    finally { setBusy(false); }
  };
  return <section className="instrument mt-4 p-4">
    <h3 className="flex items-center gap-2 font-semibold"><Factory className="h-4 w-4 text-amber" />Direct factory deal</h3>
    {!hub.eligible ? <p className="mt-2 text-sm text-muted-foreground">{hub.installed === false ? `New orders need the warehouse module at ${hub.icao}: build it on the base card. Goods already ordered still arrive and can be shipped.` : `New orders need airport level L${rules.min_level}.`}</p>
    : !hub.boom?.active ? <p className="mt-2 text-sm text-muted-foreground">Factories at {hub.icao} take direct orders only during an active production boom. A boom starts 12 h after enough matching cargo is delivered to {hub.icao}.</p>
    : storable.length === 0 ? <p className="mt-2 text-sm text-muted-foreground">{hub.icao} produces nothing that can be stored{hub.exports.length ? ` (${hub.exports.map(categoryShort).join(", ")} spoil too fast)` : ""}.</p>
    : <>
      <p className="mt-2 text-sm">Production boom at <b className="readout">{hub.icao}</b> is <span className="text-amber">active</span> and ends {timeLeft(hub.boom.expires_at, Date.now())}.</p>
      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        <div className="rounded bg-panel px-3 py-2"><p className="readout text-[11px] uppercase text-muted-foreground">Your limit this boom</p><p className="readout text-lg">{kgFmt(Math.max(0, rules.per_boom_kg - hub.boom.ordered_kg))} kg</p></div>
        <div className="rounded bg-panel px-3 py-2"><p className="readout text-[11px] uppercase text-muted-foreground">Free space</p><p className="readout text-lg">{kgFmt(Math.max(0, hub.capacity - hub.stored - hub.reserved - hub.incoming))} kg</p></div>
        <div className="rounded bg-panel px-3 py-2"><p className="readout text-[11px] uppercase text-muted-foreground">You can order now</p><p className="readout text-lg text-primary">{kgFmt(room)} kg</p></div>
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_10rem_auto] sm:items-end">
        <label className="text-xs text-muted-foreground">Category
          <Select value={category ?? ""} onValueChange={v => setCat(v as FreightCategory)}><SelectTrigger aria-label="Category" className="mt-1"><SelectValue /></SelectTrigger>
            <SelectContent>{storable.map(c => <SelectItem key={c} value={c}>{categoryLabel(c)} · keeps {shelfLabel(board.categories?.[c]?.shelf_h ?? 0)}</SelectItem>)}</SelectContent></Select></label>
        <label className="text-xs text-muted-foreground">Order (kg)<Input className="readout mt-1" inputMode="numeric" value={kg} placeholder={String(room)} onChange={e => setKg(e.target.value.replace(/\D/g, ""))} /></label>
        <Button disabled={busy || !valid} onClick={submit}><Package className="h-4 w-4" />Place order{n > 0 ? ` · ${formatCr(fee)}` : ""}</Button>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">Delivered in up to {rules.tranches} tranches, one every {rules.tranche_hours} h or faster so the last one arrives before the boom ends. Locked bonus +{pct(rules.locked_pct)}. Shelf life {shelfLabel(shelf)} from each delivery. The order fee is {Math.round(rules.fee_pct * 100)} % of the base cargo value at {rules.fee_ref_nm} NM, paid now and not refundable. Never taken from the shared boom or the cargo pools.</p>
      {n > room && <p role="alert" className="mt-1 text-sm text-amber">You can order at most {kgFmt(room)} kg now.</p>}
    </>}
  </section>;
}

function Destinations({ hub, shipping }: { hub: WarehouseHub; shipping: boolean }) {
  const hasStock = hub.stored > 0;
  const { data: rows = [], isPending } = useQuery(warehouseDestinationsQuery(hub.icao, hasStock));
  // CR-100: same cached read as the Scheduled routes section on this page. Your own routes come first, then demand as ranked in SQL.
  const { data: pledges } = useQuery(routePledgesQuery);
  const routeTo = (icao: string) => (pledges?.enabled ? routeBetween(pledges.routes, hub.icao, icao) : null);
  const sorted = [...rows].sort((a, b) => Number(!!routeTo(b.icao)) - Number(!!routeTo(a.icao)));
  const [ship, setShip] = useState<WarehouseDestination | null>(null);
  return <section className="instrument mt-4 overflow-hidden">
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3"><h3 className="font-semibold">Who needs your goods</h3><p className="text-xs text-muted-foreground">Your scheduled routes first, then demand · read when opened · market cycle 12 h</p></div>
    {hasStock && <AirportCheck hub={hub} shipping={shipping} routeTo={routeTo} onShip={setShip} />}
    {!hasStock ? <p className="px-4 py-6 text-center text-sm text-muted-foreground">Destinations appear when goods are in stock.</p>
    : isPending ? <p className="px-4 py-6 text-center text-sm text-muted-foreground">Looking for buyers…</p>
    : sorted.length === 0 ? <p className="px-4 py-6 text-center text-sm text-muted-foreground">No larger airport nearby imports these goods right now.</p>
    : <div className="overflow-x-auto"><table className="w-full text-sm">
      <thead><tr className="readout text-left text-[11px] uppercase text-muted-foreground"><th className="px-4 py-2">Destination</th><th className="px-4 py-2 text-right">NM</th><th className="px-4 py-2">Needs</th><th className="px-4 py-2 text-right">Demand</th><th className="px-4 py-2">Boom</th><th className="px-4 py-2 text-right">Your rate</th><th className="px-4 py-2 text-right">Est. per kg</th>{shipping && <th className="px-4 py-2" />}</tr></thead>
      <tbody>{sorted.map(d => <tr key={d.icao} className="border-t border-border">
        <td className="px-4 py-2"><span className="readout font-semibold">{d.icao}</span> <span className="text-muted-foreground">{d.name}</span><RouteTag route={routeTo(d.icao)} /></td>
        <td className="readout px-4 py-2 text-right">{d.nm}</td>
        <td className="px-4 py-2">{d.needs.map(categoryShort).join(", ")}</td>
        <td className="readout px-4 py-2 text-right">{Math.round(d.demand_pct * 100)}%</td>
        <td className="px-4 py-2">{d.boom ? <span className="text-amber">active</span> : "—"}</td>
        <td className="readout px-4 py-2 text-right text-primary">+{pct(d.bonus_pct)} <span className="text-muted-foreground">{d.market_pct > 0 && d.market_pct >= d.bonus_pct ? "live" : "locked"}</span></td>
        <td className="readout px-4 py-2 text-right">{formatCr(d.est_per_kg)}</td>
        {shipping && <td className="px-4 py-2 text-right"><Button size="sm" variant="outline" onClick={() => setShip(d)}><PlaneTakeoff className="h-3.5 w-3.5" />Ship</Button></td>}
      </tr>)}</tbody>
    </table></div>}
    <p className="flex items-start gap-2 border-t border-border px-4 py-3 text-xs text-muted-foreground"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />{shipping ? "The list shows larger airports near the hub; check any other airport by its ICAO code. Only airports that import the category take warehouse goods." : "Shipping is not available right now."} Estimates use the belly rate and leave out freighter rates, the long-haul curve, short hops and reputation; the exact price is fixed when you dispatch.</p>
    {shipping && <ShipDialog hub={hub} dest={ship} route={ship ? routeTo(ship.icao) : null} onClose={() => setShip(null)} />}
  </section>;
}

/** CR-148: any airport by its ICAO code, also one the list leaves out. One read per press of Check, nothing while typing. */
function AirportCheck({ hub, shipping, routeTo, onShip }: { hub: WarehouseHub; shipping: boolean; routeTo: (icao: string) => ScheduledRoute | null; onShip: (d: WarehouseDestination) => void }) {
  const [text, setText] = useState("");
  const [icao, setIcao] = useState<string | null>(null);
  const inStock = [...new Set(hub.lots.filter(l => l.status === "STORED" && l.kg_left > 0 && Date.parse(l.expires_at) > Date.now()).map(l => l.category))];
  const { data, error, isFetching, refetch } = useQuery(warehouseCheckQuery(hub.icao, icao, inStock));
  const message = icao && data ? checkMessage(data, icao) : null;
  const check = () => { if (!validIcao(text)) return; if (text === icao && error) void refetch(); else setIcao(text); };
  return <div className="border-b border-border px-4 py-3">
    <form className="flex flex-wrap items-end gap-2" onSubmit={e => { e.preventDefault(); check(); }}>
      <label className="text-xs text-muted-foreground">Check another airport (ICAO)
        <Input className="readout mt-1 w-40" value={text} placeholder="ICAO" autoComplete="off" spellCheck={false} onChange={e => setText(cleanIcao(e.target.value))} /></label>
      <Button type="submit" variant="outline" disabled={!validIcao(text) || isFetching}><Search className="h-4 w-4" />{isFetching ? "Checking…" : "Check"}</Button>
    </form>
    <div aria-live="polite">
      {icao && !isFetching && (error ? <p className="mt-2 text-sm text-destructive">{displayTerminology(error.message)}</p>
        : message ? <p className="mt-2 text-sm text-amber">{message}</p>
        : data?.status === "OK" && <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded border border-primary/40 bg-primary/5 px-3 py-3">
          <div className="min-w-0">
            <p><span className="readout font-semibold">{data.icao}</span> <span className="text-sm text-muted-foreground">{data.name}</span></p>
            <RouteTag route={routeTo(data.icao)} />
            <p className="mt-1 text-sm">Needs {data.needs.map(categoryLabel).join(" and ")} from your stock</p>
            <p className="readout mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
              <span>{data.nm} NM</span>
              {data.runway_ft ? <span>Runway {kgFmt(data.runway_ft)} ft</span> : null}
              <span>Demand {Math.round(data.demand_pct * 100)}%</span>
              {data.boom && <span className="text-amber">Boom active</span>}
              <span className="text-primary">+{pct(data.bonus_pct)} {data.market_pct > 0 && data.market_pct >= data.bonus_pct ? "live" : "locked"}</span>
              <span>Est. {formatCr(data.est_per_kg)} per kg</span>
            </p>
          </div>
          {shipping && <Button size="sm" onClick={() => onShip(data)}><PlaneTakeoff className="h-3.5 w-3.5" />Ship</Button>}
        </div>)}
    </div>
  </div>;
}

/** Marks a destination that is one of your scheduled routes, with this week's progress. */
function RouteTag({ route }: { route: ScheduledRoute | null }) {
  if (!route) return null;
  const w = route.week;
  return <span className="readout mt-1 flex w-fit items-center gap-1 rounded bg-primary/15 px-1.5 py-0.5 text-[10px] text-primary"><CalendarClock className="h-3 w-3" aria-hidden />YOUR ROUTE {route.flight_number} · {!w ? "starts Monday" : w.frozen ? "frozen this week" : `${w.pax} / ${w.target} PAX`}</span>;
}

const NO_CHOICE: Partial<Record<FreightCategory, { on: boolean; kg: string }>> = {};

/** Load one aircraft: any mix of stored goods the destination imports, topped up from the airport pool (docs/sql/0203). */
function ShipDialog({ hub, dest, route, onClose }: { hub: WarehouseHub; dest: WarehouseDestination | null; route: ScheduledRoute | null; onClose: () => void }) {
  const qc = useQueryClient();
  const aircraft = hub.aircraft ?? [];
  const stockOf = (c: FreightCategory) => hub.lots.filter(l => l.category === c && l.status === "STORED" && Date.parse(l.expires_at) > Date.now()).reduce((a, l) => a + l.kg_left, 0);
  const stored = [...new Set(hub.lots.map(l => l.category))].map(c => ({ category: c, stock: stockOf(c), wanted: !!dest?.needs.includes(c) })).filter(c => c.stock > 0)
    .sort((a, b) => Number(b.wanted) - Number(a.wanted));
  const [acId, setAcId] = useState("");
  const [picked, setPicked] = useState(NO_CHOICE);
  const [fill, setFill] = useState(true);
  const [pax, setPax] = useState("");
  /** null = not edited: the number of your scheduled route, if this is one. */
  const [numEdit, setNum] = useState<string | null>(null);
  const num = numEdit ?? route?.flight_number ?? "";
  const [quote, setQuote] = useState<ShipmentQuote | null>(null);
  const [fuel, setFuel] = useState<FuelChoice>(NO_FUEL_CHOICE);
  /** Fuel weight changes how much market cargo fits, so this window prices the load again once the slider rests. */
  const [repricing, setRepricing] = useState(false);
  const repriceTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const repriceRun = useRef(0);
  useEffect(() => () => clearTimeout(repriceTimer.current), []);
  const [busy, setBusy] = useState(false);
  const ac = aircraft.find(a => a.id === acId) ?? aircraft[0];
  const wanted = stored.filter(c => c.wanted);
  // With one matching kind of goods there is nothing to choose, so it starts selected.
  const choice = (c: FreightCategory) => picked[c] ?? { on: wanted.length === 1, kg: "" };
  const load = loadLines(wanted.map(c => ({ ...c, ...choice(c.category) })), ac?.cargo_kg ?? 0);
  const allOn = wanted.length > 0 && wanted.every(c => choice(c.category).on);
  const p = ac?.is_freighter ? null : pax === "" ? null : Number(pax);
  const numOk = num === "" || /^[A-Z][A-Z0-9]{2,7}$/.test(num);
  const valid = !!ac && !!dest && load.lines.length > 0 && !load.error && numOk && (p === null || (Number.isInteger(p) && p >= 0 && p <= ac.pax));
  const input = (marketKg: number | null, targetFuelGal: number | null) => ({ aircraft: ac!.id, destination: dest!.icao, lines: load.lines, marketKg, passengers: p, flightNumber: num, targetFuelGal });
  const maxFuel = quote && !quote.error ? maxFuelWithoutMarketCargo(quote, quote.warehouse?.market_kg ?? 0) : undefined;
  const tank = quote?.tank ? tankWithTarget(quote.tank, fuel.targetGal, maxFuel) : null;
  const stopReprice = () => { clearTimeout(repriceTimer.current); repriceRun.current++; setRepricing(false); };
  const reset = () => { stopReprice(); setQuote(null); setFuel(NO_FUEL_CHOICE); };
  const changeFuel = (next: FuelChoice) => {
    // A scheduled route keeps its own flight number; otherwise the SimBrief number fills the field, as in /dispatch.
    if (next.simbrief?.flightNumber && next.simbrief !== fuel.simbrief && !route) setNum(next.simbrief.flightNumber);
    setFuel(next);
    if (!fill || next.targetGal === fuel.targetGal) return;
    stopReprice(); setRepricing(true);
    const run = repriceRun.current;
    repriceTimer.current = setTimeout(async () => {
      try {
        const q = await quoteShipment(input(null, next.targetGal));
        if (run !== repriceRun.current) return;
        if (q.error) { toast.error(displayTerminology(q.error)); setFuel({ ...next, targetGal: quote?.tank?.target_fuel_gal ?? null }); } else setQuote(q);
      } catch (e) {
        if (run !== repriceRun.current) return;
        toast.error(e instanceof Error ? displayTerminology(e.message) : "Something went wrong");
        setFuel({ ...next, targetGal: quote?.tank?.target_fuel_gal ?? null });
      }
      setRepricing(false);
    }, 400);
  };
  const pick = (c: FreightCategory, v: Partial<{ on: boolean; kg: string }>) => { setPicked(s => ({ ...s, [c]: { ...choice(c), ...v } })); reset(); };
  const close = () => { if (!busy) { onClose(); reset(); setPicked(NO_CHOICE); setFill(true); setPax(""); setNum(null); } };
  const getQuote = async () => {
    if (!valid) return;
    stopReprice(); setFuel(NO_FUEL_CHOICE);
    setBusy(true);
    try { setQuote(await quoteShipment(input(fill ? null : 0, null))); } catch (e) { toast.error(e instanceof Error ? displayTerminology(e.message) : "Something went wrong"); } finally { setBusy(false); }
  };
  const send = async () => {
    if (!valid || !quote || repricing) return;
    setBusy(true);
    try {
      const market = quote.warehouse?.market_kg ?? 0;
      await dispatchShipment({ ...input(market, fuel.targetGal !== null && tank ? tank.target_fuel_gal : null), routeWaypoints: fuel.simbrief?.route ?? undefined });
      await qc.invalidateQueries({ refetchType: "none" });
      await qc.invalidateQueries({ queryKey: WAREHOUSE_KEY });
      toast.success(`${ac!.registration} dispatched to ${dest!.icao} with ${kgLabel(load.total)} from the warehouse${market > 0 ? ` and up to ${kgLabel(market)} from the airport` : ""}`);
      setBusy(false); onClose(); reset(); setPicked(NO_CHOICE); setFill(true); setPax(""); setNum(null);
    } catch (e) { toast.error(e instanceof Error ? displayTerminology(e.message) : "Something went wrong"); setBusy(false); }
  };
  const w = quote?.warehouse;
  return <Dialog open={!!dest} onOpenChange={o => { if (!o) close(); }}>
    <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
      <DialogTitle>Ship from {hub.icao} to {dest?.icao}</DialogTitle>
      <DialogDescription>Goods leave the warehouse oldest lot first. Every kind of goods is priced on its own at dispatch: its locked bonus or the live market rate, whichever is higher. A cancelled flight brings the goods back; a landing anywhere else uses them up.</DialogDescription>
      {aircraft.length === 0 ? <p className="text-sm text-muted-foreground">None of your aircraft is available at {hub.icao}. Bring one here first.</p>
      : wanted.length === 0 ? <p className="text-sm text-muted-foreground">Nothing in stock that {dest?.icao} imports.</p>
      : <div className="space-y-3">
        <label className="block text-xs text-muted-foreground">Aircraft
          <Select value={ac?.id ?? ""} onValueChange={v => { setAcId(v); reset(); }}><SelectTrigger aria-label="Aircraft" className="mt-1"><SelectValue /></SelectTrigger>
            <SelectContent>{aircraft.map(a => <SelectItem key={a.id} value={a.id}>{a.registration} · {a.model} · {kgFmt(a.cargo_kg)} kg{a.is_freighter ? " · freighter" : ""}</SelectItem>)}</SelectContent></Select></label>
        <fieldset className="rounded border border-border">
          <legend className="ml-3 px-1 text-xs text-muted-foreground">Goods from your warehouse</legend>
          {wanted.length > 1 && <label className="flex cursor-pointer items-center gap-2 px-3 pb-2 text-sm"><Checkbox checked={allOn} onCheckedChange={v => { setPicked(Object.fromEntries(wanted.map(c => [c.category, { ...choice(c.category), on: v === true }]))); reset(); }} />Select all</label>}
          {stored.map(c => { const ch = choice(c.category); const line = load.lines.find(l => l.category === c.category);
            return <div key={c.category} className={`flex flex-wrap items-center justify-between gap-2 border-t border-border px-3 py-2 text-sm ${c.wanted ? "" : "text-muted-foreground"}`}>
              <label className={`flex items-center gap-2 ${c.wanted ? "cursor-pointer" : ""}`}><Checkbox checked={c.wanted && ch.on} disabled={!c.wanted} onCheckedChange={v => pick(c.category, { on: v === true })} />
                <span>{categoryLabel(c.category)} <span className="readout text-xs text-muted-foreground">{kgFmt(c.stock)} kg in stock</span></span></label>
              {!c.wanted ? <span className="text-xs">{dest?.icao} does not import this</span>
                : ch.on && <span className="flex items-center gap-2"><Input aria-label={`${categoryLabel(c.category)}, kg`} className="readout h-8 w-28 text-right" inputMode="numeric" value={ch.kg} placeholder={String(line?.kg ?? 0)} onChange={e => pick(c.category, { kg: e.target.value.replace(/\D/g, "").slice(0, 7) })} />kg</span>}
            </div>; })}
          <label className="flex cursor-pointer items-start gap-2 border-t border-border px-3 py-2 text-sm"><Checkbox className="mt-0.5" checked={fill} onCheckedChange={v => { setFill(v === true); reset(); }} />
            <span>Fill the rest with market cargo<span className="block text-xs text-muted-foreground">Taken from the {hub.icao} {ac?.is_freighter ? "freighter terminal" : "cargo pool"} at the normal market rate, up to the hold and weight limits.</span></span></label>
        </fieldset>
        {load.error && <p role="alert" className="text-sm text-amber">{load.error}</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          {!ac?.is_freighter && <label className="text-xs text-muted-foreground">Passengers (blank = as many as possible)<Input className="readout mt-1" inputMode="numeric" value={pax} onChange={e => { setPax(e.target.value.replace(/\D/g, "")); reset(); }} /></label>}
          <label className="text-xs text-muted-foreground">Flight number (optional)<Input className="readout mt-1" maxLength={8} value={num} placeholder="SSK101" onChange={e => setNum(e.target.value.toUpperCase().trim())} /></label>
        </div>
        {route && <p className="flex items-start gap-2 text-xs text-muted-foreground"><CalendarClock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />{!route.week ? `Your scheduled route ${route.flight_number} starts next Monday, so this flight does not count yet.`
          : route.week.frozen ? `Your scheduled route ${route.flight_number} is frozen this week, so this flight does not count.`
          : ac?.is_freighter || p === 0 ? `Your scheduled route ${route.flight_number} counts passengers, so a flight without them does not count.`
          : `Counts towards your scheduled route ${route.flight_number}: ${route.week.pax} of ${route.week.target} PAX this week.`}</p>}
        {quote && (quote.error ? <p role="alert" className="text-sm text-destructive">{fuelErrorHint(displayTerminology(quote.error))}</p>
          : <dl className="readout grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 rounded bg-panel p-3 text-sm">
            {w?.lines.map(l => <Fragment key={l.category}><dt className="text-muted-foreground">{categoryShort(l.category)} · {kgFmt(l.kg)} kg · +{pct(l.bonus_pct)} {l.live_pct > l.locked_pct ? "live" : "locked"}</dt><dd className="text-right">{formatCr(l.revenue)}</dd></Fragment>)}
            {fill && <><dt className="text-muted-foreground">Market cargo · {kgFmt(w?.market_kg ?? 0)} kg</dt><dd className="text-right">{formatCr(w?.market_revenue ?? 0)}</dd></>}
            <dt className="border-t border-border pt-1 text-muted-foreground">Hold</dt><dd className="border-t border-border pt-1 text-right">{kgFmt(quote.cargo_kg ?? 0)} of {kgFmt(quote.cargo_capacity_kg ?? 0)} kg</dd>
            {!ac?.is_freighter && <><dt className="text-muted-foreground">Passengers</dt><dd className="text-right">{quote.passengers ?? 0}</dd></>}
            <dt className="text-muted-foreground">Total revenue</dt><dd className="text-right">{formatCr(quote.revenue ?? 0)}</dd>
            <dt className="font-semibold">Estimated margin</dt><dd className={`text-right font-semibold ${(quote.net ?? 0) >= 0 ? "text-primary" : "text-destructive"}`}>{formatCr(quote.net ?? 0)}</dd>
          </dl>)}
        {quote && !quote.error && <MissionFuelPanel quote={quote} origin={hub.icao} destination={dest?.icao ?? ""} choice={fuel} onChange={changeFuel} maxGal={maxFuel} showNumber={false} />}
        <p className="text-xs text-muted-foreground">{quote?.tank ? `More fuel leaves less room for market cargo.${tank?.persistent ? ` Fuel paid at dispatch: ${formatCr(tank.uplift_cost)}.` : ""} ` : quote ? "" : "Get the price first, then choose your fuel. "}The flight is tracked by ACARS like any other.</p>
        <div className="flex justify-end gap-2">
          <Button variant="outline" disabled={busy || !valid} onClick={getQuote}>Get price</Button>
          <Button disabled={busy || repricing || !valid || !quote || !!quote.error} onClick={send}><PlaneTakeoff className="h-4 w-4" />Dispatch</Button>
        </div>
      </div>}
    </DialogContent>
  </Dialog>;
}
