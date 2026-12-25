import { useState } from "react";
import { useSuspenseQuery } from "@tanstack/react-query";
import { ResponsiveContainer, ComposedChart, BarChart, Bar, Cell, Area, Line, XAxis, YAxis, Tooltip, ReferenceLine, CartesianGrid } from "recharts";
import { companyResultsQuery } from "@/lib/fleet";
import { formatCr } from "@/lib/rules";
import { cumulativeNet, dayStats, weekChangePct, weeklyRollup } from "@/lib/dashboard-rollup";

type Mode = "net" | "split" | "cash";
type RollMode = "net" | "split" | "cum";
const rollModes: { id: RollMode; label: string }[] = [{ id: "net", label: "Net" }, { id: "split", label: "Revenue / Costs" }, { id: "cum", label: "Cumulative" }];
const modes: { id: Mode; label: string }[] = [{ id: "net", label: "Net P&L" }, { id: "split", label: "Rev vs Costs" }, { id: "cash", label: "Cash flow" }];

function HudTooltip({ active, payload }: { active?: boolean; payload?: { payload: { day: string; revenue: number; expenses: number; net: number; cash: number } }[] }) {
  if (!active || !payload?.length) return null;
  const r = payload[0]?.payload; if (!r) return null;
  const margin = r.revenue > 0 ? (r.net / r.revenue) * 100 : null;
  return <div className="instrument readout min-w-44 p-3 text-xs">
    <p className="text-amber">{r.day} UTC</p>
    <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1">
      <span className="text-muted-foreground">Revenue</span><span className="text-right text-primary">{formatCr(r.revenue)}</span>
      <span className="text-muted-foreground">Costs</span><span className="text-right text-amber">{formatCr(r.expenses)}</span>
      <span className="text-muted-foreground">Net</span><span className={`text-right ${r.net >= 0 ? "text-primary" : "text-destructive"}`}>{formatCr(r.net)}</span>
      <span className="text-muted-foreground">Cash flow</span><span className="text-right">{formatCr(r.cash)}</span>
      <span className="text-muted-foreground">Margin</span><span className="text-right">{margin === null ? "—" : `${margin.toFixed(1)}%`}</span>
    </div>
  </div>;
}

export function CompanyResults() {
  const { data } = useSuspenseQuery(companyResultsQuery);
  const [mode, setMode] = useState<Mode>("net");
  const [roll, setRoll] = useState<RollMode>("net");
  const rows = data.map(r => ({ day: String(r.day), net: Number(r.net), revenue: Number(r.revenue), expenses: Number(r.expenses), cash: Number(r.cash_flow) }));
  const net = rows.reduce((n, r) => n + r.net, 0);
  const revenue = rows.reduce((n, r) => n + r.revenue, 0);
  const margin = revenue > 0 ? (net / revenue) * 100 : null;
  const peak = rows.reduce<(typeof rows)[number] | null>((b, r) => (!b || r.net > b.net ? r : b), null);
  const key = mode === "cash" ? "cash" : "net";
  const shown = mode === "split" ? (["revenue", "expenses"] as const) : ([key] as const);
  const max = Math.max(0, ...rows.flatMap(r => shown.map(k => r[k])));
  const min = Math.min(0, ...rows.flatMap(r => shown.map(k => r[k])));
  const split = `${(max / (max - min || 1)) * 100}%`;
  // CR-75: lower half, derived from the same 30 rows (no request).
  const weeks = weeklyRollup(rows);
  const change = weekChangePct(weeks);
  const cum = cumulativeNet(rows);
  const stats = dayStats(rows);
  const weekData = weeks.map(w => ({ label: w.days < 7 ? `${w.label} (${w.days} d)` : w.label, net: w.net, revenue: w.revenue, expenses: w.expenses }));
  return <section className="instrument flex min-w-0 flex-col p-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-xs uppercase text-muted-foreground">Operating result · 30 days · UTC</h2>
      <div className="flex rounded-sm border border-border p-0.5" role="group" aria-label="Chart layer">
        {modes.map(m => <button key={m.id} type="button" onClick={() => setMode(m.id)} aria-pressed={mode === m.id} className={`readout rounded-sm px-2 py-0.5 text-[11px] ${mode === m.id ? "bg-primary/15 text-primary" : "text-muted-foreground hover:text-foreground"}`}>{m.label}</button>)}
      </div>
    </div>
    <dl className="readout mt-3 grid grid-cols-3 gap-3 text-xs">
      <div><dt className="text-muted-foreground">30d net</dt><dd className={`text-lg ${net >= 0 ? "text-primary" : "text-destructive"}`}>{formatCr(net)}</dd></div>
      <div><dt className="text-muted-foreground">Op. margin</dt><dd className="text-lg text-amber">{margin === null ? "—" : `${margin.toFixed(1)}%`}</dd></div>
      <div><dt className="text-muted-foreground">Peak day</dt><dd className="text-lg">{peak && peak.net > 0 ? formatCr(peak.net) : "—"}</dd><dd className="text-muted-foreground">{peak && peak.net > 0 ? peak.day.slice(5) : ""}</dd></div>
    </dl>
    <div className="mt-3 h-44 w-full" aria-label="Daily company results chart">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <defs>
            <linearGradient id="cr-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--primary)" stopOpacity={0.45} />
              <stop offset={split} stopColor="var(--primary)" stopOpacity={0.05} />
              <stop offset={split} stopColor="var(--destructive)" stopOpacity={0.05} />
              <stop offset="100%" stopColor="var(--destructive)" stopOpacity={0.4} />
            </linearGradient>
            <linearGradient id="cr-stroke" x1="0" y1="0" x2="0" y2="1">
              <stop offset={split} stopColor="var(--primary)" /><stop offset={split} stopColor="var(--destructive)" />
            </linearGradient>
          </defs>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
          <XAxis dataKey="day" tickFormatter={s => String(s).slice(5)} minTickGap={40} stroke="var(--muted-foreground)" tick={{ fontSize: 10 }} />
          <YAxis width={55} stroke="var(--muted-foreground)" tick={{ fontSize: 10 }} tickFormatter={v => formatCr(Number(v))} />
          <Tooltip content={<HudTooltip />} cursor={{ stroke: "var(--amber)", strokeDasharray: "3 3" }} />
          <ReferenceLine y={0} stroke="var(--muted-foreground)" strokeDasharray="4 4" />
          {mode === "split" && <Area type="monotone" dataKey="revenue" name="Revenue" stroke="var(--primary)" fill="var(--primary)" fillOpacity={0.12} strokeWidth={2} dot={false} isAnimationActive={false} />}
          {mode === "split" && <Line type="monotone" dataKey="expenses" name="Costs" stroke="var(--amber)" strokeWidth={2} dot={false} isAnimationActive={false} />}
          {mode !== "split" && <Area type="monotone" dataKey={key} stroke="url(#cr-stroke)" fill="url(#cr-fill)" strokeWidth={2} dot={false} activeDot={{ r: 3, fill: "var(--amber)" }} isAnimationActive={false} />}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
    <div className="mt-4 flex min-h-[11rem] flex-1 flex-col border-t border-border pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs uppercase text-muted-foreground">{roll === "cum" ? "Cumulative net result · 30 days" : "Weekly roll-up · last 4 weeks"}</h3>
        <div className="flex rounded-sm border border-border p-0.5" role="group" aria-label="Roll-up view">
          {rollModes.map(m => <button key={m.id} type="button" onClick={() => setRoll(m.id)} aria-pressed={roll === m.id} className={`readout rounded-sm px-2 py-0.5 text-[11px] ${roll === m.id ? "bg-primary/15 text-primary" : "text-muted-foreground hover:text-foreground"}`}>{m.label}</button>)}
        </div>
      </div>
      <div className="mt-2 min-h-[8rem] flex-1" aria-label="Weekly company results chart">
        {rows.length < 2 ? <p className="py-6 text-center text-xs text-muted-foreground">Not enough days yet.</p> : (
          <ResponsiveContainer width="100%" height="100%">
            {roll === "cum" ? (
              <ComposedChart data={cum.points} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
                <XAxis dataKey="day" tickFormatter={s => String(s).slice(5)} minTickGap={40} stroke="var(--muted-foreground)" tick={{ fontSize: 10 }} />
                <YAxis width={55} stroke="var(--muted-foreground)" tick={{ fontSize: 10 }} tickFormatter={v => formatCr(Number(v))} />
                <Tooltip formatter={v => formatCr(Number(v))} labelFormatter={l => `${l} UTC`} contentStyle={{ background: "var(--panel)", border: "1px solid var(--border)", fontSize: 12 }} />
                <ReferenceLine y={0} stroke="var(--muted-foreground)" strokeDasharray="4 4" />
                <Area type="monotone" dataKey="cum" name="Cumulative net" stroke="var(--primary)" fill="var(--primary)" fillOpacity={0.12} strokeWidth={2} dot={false} isAnimationActive={false} />
              </ComposedChart>
            ) : (
              <BarChart data={weekData} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
                <XAxis dataKey="label" stroke="var(--muted-foreground)" tick={{ fontSize: 10 }} />
                <YAxis width={55} stroke="var(--muted-foreground)" tick={{ fontSize: 10 }} tickFormatter={v => formatCr(Number(v))} />
                <Tooltip formatter={v => formatCr(Number(v))} cursor={{ fill: "var(--muted)", opacity: 0.3 }} contentStyle={{ background: "var(--panel)", border: "1px solid var(--border)", fontSize: 12 }} />
                <ReferenceLine y={0} stroke="var(--muted-foreground)" strokeDasharray="4 4" />
                {/* No <>…</> around bars: recharts 2 (react-is 18) does not see through React 19 fragments and draws nothing. */}
                {roll === "net" && <Bar dataKey="net" name="Net" radius={[3, 3, 0, 0]} isAnimationActive={false}>{weekData.map((w, i) => <Cell key={i} fill={w.net >= 0 ? "var(--primary)" : "var(--destructive)"} fillOpacity={i === weekData.length - 1 ? 1 : 0.65} />)}</Bar>}
                {roll === "split" && <Bar dataKey="revenue" name="Revenue" fill="var(--primary)" radius={[3, 3, 0, 0]} isAnimationActive={false} />}
                {roll === "split" && <Bar dataKey="expenses" name="Costs" fill="var(--amber)" radius={[3, 3, 0, 0]} isAnimationActive={false} />}
              </BarChart>
            )}
          </ResponsiveContainer>
        )}
      </div>
      <p className="readout mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
        {roll === "cum"
          ? <><span>Max drawdown <b className="font-medium text-foreground">{cum.maxDrawdown > 0 ? `${formatCr(-cum.maxDrawdown)}${cum.troughDay ? ` · ${String(cum.troughDay).slice(5)}` : ""}` : "none"}</b></span></>
          : <>{change !== null && <span>This week vs last <b className={`font-medium ${change >= 0 ? "text-primary" : "text-destructive"}`}>{change >= 0 ? "▲ +" : "▼ "}{change.toFixed(0)} %</b></span>}</>}
        <span>Profitable days <b className="font-medium text-foreground">{stats.profitable} / {stats.total}</b></span>
        {stats.best && <span>Best day <b className="font-medium text-foreground">{formatCr(stats.best.net)} · {stats.best.day.slice(5)}</b></span>}
      </p>
    </div>
  </section>;
}
