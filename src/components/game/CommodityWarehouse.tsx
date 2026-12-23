import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Factory, Package, PlaneTakeoff, RefreshCw, Warehouse as WarehouseIcon, Info } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { displayTerminology } from "@/lib/display-terminology";
import { formatCr } from "@/lib/rules";
import type { FreightCategory } from "@/lib/freight-matrix";
import {
  WAREHOUSE_KEY, categoryLabel, categoryShort, dispatchShipment, factoryFee, hasGoods, orderRoom, pct, placeFactoryOrder, quoteShipment, shelfLabel, timeLeft,
  warehouseDestinationsQuery, warehouseQuery, type ShipmentQuote, type WarehouseBoard, type WarehouseDestination, type WarehouseHub,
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
        <Destinations hub={hub} shipping={!!board.shipping} />
      </>}
    </DialogContent>
  </Dialog>;
}

function StockTable({ hub }: { hub: WarehouseHub }) {
  const now = Date.now();
  const lots = hub.lots.filter(l => l.status === "STORED" && Date.parse(l.expires_at) > now && l.kg_left + l.kg_reserved > 0);
  const gone = hub.lots.filter(l => l.status === "EXPIRED" || Date.parse(l.expires_at) <= now).filter(l => l.kg_expired > 0 || l.kg_left > 0);
  const arriving = hub.orders.filter(o => o.status === "ACTIVE");
  const firstId = lots[0]?.id;
  return <section className="instrument mt-4 overflow-hidden">
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3"><h3 className="font-semibold">In stock</h3><p className="text-xs text-muted-foreground">Oldest lot ships first. Expired lots are lost.</p></div>
    <div className="overflow-x-auto"><table className="w-full text-sm">
      <thead><tr className="readout text-left text-[11px] uppercase text-muted-foreground"><th className="px-4 py-2">Category</th><th className="px-4 py-2 text-right">kg</th><th className="px-4 py-2 text-right">Locked bonus</th><th className="px-4 py-2">Expires</th></tr></thead>
      <tbody>
        {lots.length === 0 && <tr><td colSpan={4} className="px-4 py-6 text-center text-muted-foreground">The warehouse is empty.</td></tr>}
        {lots.map(l => <tr key={l.id} className="border-t border-border">
          <td className="px-4 py-2">{categoryLabel(l.category)}</td>
          <td className="readout px-4 py-2 text-right">{kgFmt(l.kg_left)}{l.kg_reserved > 0 && <span className="text-muted-foreground"> + {kgFmt(l.kg_reserved)} on board</span>}</td>
          <td className="readout px-4 py-2 text-right text-primary">+{pct(l.locked_pct)}</td>
          <td className="px-4 py-2"><span className={Date.parse(l.expires_at) - now < 24 * 3_600_000 ? "text-amber" : ""}>{timeLeft(l.expires_at, now)}</span>{l.id === firstId && lots.length > 1 && <span className="readout ml-2 rounded bg-amber/15 px-1.5 py-0.5 text-[10px] text-amber">SHIPS FIRST</span>}</td>
        </tr>)}
        {arriving.map(o => <tr key={o.id} className="border-t border-border text-muted-foreground">
          <td className="px-4 py-2">{categoryLabel(o.category)}</td>
          <td className="readout px-4 py-2 text-right">{kgFmt(o.kg_ordered - o.kg_delivered)}</td>
          <td className="px-4 py-2 text-right">arriving</td>
          <td className="px-4 py-2">{o.tranches_done} of {o.tranches} tranches · next {timeLeft(o.next_at, now).replace("expired", "at the next update")}</td>
        </tr>)}
        {(hub.shipments ?? []).filter(x => x.status === "IN_FLIGHT").map(x => <tr key={x.id} className="border-t border-border text-muted-foreground">
          <td className="px-4 py-2">{categoryLabel(x.category)}</td><td className="readout px-4 py-2 text-right">{kgFmt(x.kg)}</td><td className="px-4 py-2 text-right">on board</td><td className="px-4 py-2">flying to {x.destination}</td>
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
          <Select value={category} onValueChange={v => setCat(v as FreightCategory)}><SelectTrigger aria-label="Category" className="mt-1"><SelectValue /></SelectTrigger>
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
  const sorted = rows;
  const [ship, setShip] = useState<WarehouseDestination | null>(null);
  return <section className="instrument mt-4 overflow-hidden">
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3"><h3 className="font-semibold">Who needs your goods</h3><p className="text-xs text-muted-foreground">Top 20 by demand · read when opened · market cycle 12 h</p></div>
    {!hasStock ? <p className="px-4 py-6 text-center text-sm text-muted-foreground">Destinations appear when goods are in stock.</p>
    : isPending ? <p className="px-4 py-6 text-center text-sm text-muted-foreground">Looking for buyers…</p>
    : sorted.length === 0 ? <p className="px-4 py-6 text-center text-sm text-muted-foreground">No airport nearby imports these goods right now.</p>
    : <div className="overflow-x-auto"><table className="w-full text-sm">
      <thead><tr className="readout text-left text-[11px] uppercase text-muted-foreground"><th className="px-4 py-2">Destination</th><th className="px-4 py-2 text-right">NM</th><th className="px-4 py-2">Needs</th><th className="px-4 py-2 text-right">Demand</th><th className="px-4 py-2">Boom</th><th className="px-4 py-2 text-right">Your rate</th><th className="px-4 py-2 text-right">Est. per kg</th>{shipping && <th className="px-4 py-2" />}</tr></thead>
      <tbody>{sorted.map(d => <tr key={d.icao} className="border-t border-border">
        <td className="px-4 py-2"><span className="readout font-semibold">{d.icao}</span> <span className="text-muted-foreground">{d.name}</span></td>
        <td className="readout px-4 py-2 text-right">{d.nm}</td>
        <td className="px-4 py-2">{d.needs.map(categoryShort).join(", ")}</td>
        <td className="readout px-4 py-2 text-right">{Math.round(d.demand_pct * 100)}%</td>
        <td className="px-4 py-2">{d.boom ? <span className="text-amber">active</span> : "—"}</td>
        <td className="readout px-4 py-2 text-right text-primary">+{pct(d.bonus_pct)} <span className="text-muted-foreground">{d.market_pct > 0 && d.market_pct >= d.bonus_pct ? "live" : "locked"}</span></td>
        <td className="readout px-4 py-2 text-right">{formatCr(d.est_per_kg)}</td>
        {shipping && <td className="px-4 py-2 text-right"><Button size="sm" variant="outline" onClick={() => setShip(d)}><PlaneTakeoff className="h-3.5 w-3.5" />Ship</Button></td>}
      </tr>)}</tbody>
    </table></div>}
    <p className="flex items-start gap-2 border-t border-border px-4 py-3 text-xs text-muted-foreground"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />{shipping ? "Only airports that import the category take warehouse goods." : "Shipping is not available right now."} Estimates leave out the long-haul curve, short hops and reputation; the exact price is fixed when you dispatch.</p>
    {shipping && <ShipDialog hub={hub} dest={ship} onClose={() => setShip(null)} />}
  </section>;
}

function ShipDialog({ hub, dest, onClose }: { hub: WarehouseHub; dest: WarehouseDestination | null; onClose: () => void }) {
  const qc = useQueryClient();
  const aircraft = hub.aircraft ?? [];
  const stockOf = (c: FreightCategory) => hub.lots.filter(l => l.category === c && l.status === "STORED" && Date.parse(l.expires_at) > Date.now()).reduce((a, l) => a + l.kg_left, 0);
  const cats = (dest?.needs ?? []).filter(c => stockOf(c) > 0);
  const [acId, setAcId] = useState("");
  const [catSel, setCatSel] = useState("");
  const [kg, setKg] = useState("");
  const [pax, setPax] = useState("");
  const [num, setNum] = useState("");
  const [quote, setQuote] = useState<ShipmentQuote | null>(null);
  const [busy, setBusy] = useState(false);
  const ac = aircraft.find(a => a.id === acId) ?? aircraft[0];
  const cat = (cats.includes(catSel as FreightCategory) ? catSel : cats[0]) as FreightCategory | undefined;
  const maxKg = cat && ac ? Math.min(stockOf(cat), ac.cargo_kg) : 0;
  const n = Number(kg || maxKg);
  const p = ac?.is_freighter ? null : pax === "" ? null : Number(pax);
  const numOk = num === "" || /^[A-Z][A-Z0-9]{2,7}$/.test(num);
  const valid = !!ac && !!cat && !!dest && Number.isInteger(n) && n >= 1 && n <= maxKg && numOk && (p === null || (Number.isInteger(p) && p >= 0 && p <= ac.pax));
  const input = () => ({ aircraft: ac!.id, destination: dest!.icao, category: cat!, kg: n, passengers: p, flightNumber: num });
  const reset = () => { setQuote(null); };
  const close = () => { if (!busy) { onClose(); setQuote(null); setKg(""); setPax(""); setNum(""); } };
  const getQuote = async () => {
    if (!valid) return;
    setBusy(true);
    try { setQuote(await quoteShipment(input())); } catch (e) { toast.error(e instanceof Error ? displayTerminology(e.message) : "Something went wrong"); } finally { setBusy(false); }
  };
  const send = async () => {
    if (!valid) return;
    setBusy(true);
    try {
      await dispatchShipment(input());
      await qc.invalidateQueries({ refetchType: "none" });
      await qc.invalidateQueries({ queryKey: WAREHOUSE_KEY });
      toast.success(`${ac!.registration} dispatched to ${dest!.icao} with ${kgFmt(n)} kg of ${categoryShort(cat!)}`);
      setBusy(false); close();
    } catch (e) { toast.error(e instanceof Error ? displayTerminology(e.message) : "Something went wrong"); setBusy(false); }
  };
  return <Dialog open={!!dest} onOpenChange={o => { if (!o) close(); }}>
    <DialogContent className="max-w-xl">
      <DialogTitle>Ship from {hub.icao} to {dest?.icao}</DialogTitle>
      <DialogDescription>Goods leave the warehouse oldest lot first. The price is fixed at dispatch: your locked bonus or the live market rate, whichever is higher. A cancelled flight brings the goods back; a landing anywhere else uses them up.</DialogDescription>
      {aircraft.length === 0 ? <p className="text-sm text-muted-foreground">None of your aircraft is available at {hub.icao}. Bring one here first.</p>
      : cats.length === 0 ? <p className="text-sm text-muted-foreground">Nothing in stock that {dest?.icao} imports.</p>
      : <div className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-xs text-muted-foreground">Aircraft
            <Select value={ac?.id} onValueChange={v => { setAcId(v); reset(); }}><SelectTrigger aria-label="Aircraft" className="mt-1"><SelectValue /></SelectTrigger>
              <SelectContent>{aircraft.map(a => <SelectItem key={a.id} value={a.id}>{a.registration} · {a.model} · {kgFmt(a.cargo_kg)} kg{a.is_freighter ? " · freighter" : ""}</SelectItem>)}</SelectContent></Select></label>
          <label className="text-xs text-muted-foreground">Goods
            <Select value={cat} onValueChange={v => { setCatSel(v); reset(); }}><SelectTrigger aria-label="Goods" className="mt-1"><SelectValue /></SelectTrigger>
              <SelectContent>{cats.map(c => <SelectItem key={c} value={c}>{categoryLabel(c)} · {kgFmt(stockOf(c))} kg</SelectItem>)}</SelectContent></Select></label>
          <label className="text-xs text-muted-foreground">Load (kg, max {kgFmt(maxKg)})<Input className="readout mt-1" inputMode="numeric" value={kg} placeholder={String(maxKg)} onChange={e => { setKg(e.target.value.replace(/\D/g, "")); reset(); }} /></label>
          {!ac?.is_freighter && <label className="text-xs text-muted-foreground">Passengers (blank = as many as possible)<Input className="readout mt-1" inputMode="numeric" value={pax} onChange={e => { setPax(e.target.value.replace(/\D/g, "")); reset(); }} /></label>}
          <label className="text-xs text-muted-foreground">Flight number (optional)<Input className="readout mt-1" maxLength={8} value={num} placeholder="SSK101" onChange={e => setNum(e.target.value.toUpperCase().trim())} /></label>
        </div>
        {quote && (quote.error ? <p role="alert" className="text-sm text-destructive">{displayTerminology(quote.error)}</p>
          : <dl className="readout grid grid-cols-2 gap-x-4 gap-y-1 rounded bg-panel p-3 text-sm">
            <dt className="text-muted-foreground">Goods</dt><dd className="text-right">{kgFmt(quote.cargo_kg ?? 0)} kg · +{pct(quote.warehouse?.bonus_pct ?? 0)} {quote.warehouse && quote.warehouse.live_pct > quote.warehouse.locked_pct ? "live" : "locked"}</dd>
            <dt className="text-muted-foreground">Passengers</dt><dd className="text-right">{quote.passengers ?? 0}</dd>
            <dt className="text-muted-foreground">Cargo revenue</dt><dd className="text-right text-primary">{formatCr(quote.cargo_revenue ?? 0)}</dd>
            <dt className="text-muted-foreground">Total revenue</dt><dd className="text-right">{formatCr(quote.revenue ?? 0)}</dd>
            <dt className="font-semibold">Estimated margin</dt><dd className={`text-right font-semibold ${(quote.net ?? 0) >= 0 ? "text-primary" : "text-destructive"}`}>{formatCr(quote.net ?? 0)}</dd>
          </dl>)}
        <p className="text-xs text-muted-foreground">Fuel is planned automatically (trip + reserve). For tankering or a custom fuel load use /dispatch for normal cargo. The flight is tracked by ACARS like any other.</p>
        <div className="flex justify-end gap-2">
          <Button variant="outline" disabled={busy || !valid} onClick={getQuote}>Get price</Button>
          <Button disabled={busy || !valid || !quote || !!quote.error} onClick={send}><PlaneTakeoff className="h-4 w-4" />Dispatch</Button>
        </div>
      </div>}
    </DialogContent>
  </Dialog>;
}
