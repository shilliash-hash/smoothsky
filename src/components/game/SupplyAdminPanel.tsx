import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Save } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { crisisImpactKinds, crisisImpactKindsSchema, type CrisisImpactKinds } from "@/lib/admin-rules";
import { crisisKindLabel } from "@/lib/crisis";
import { supplyWaveAt } from "@/lib/supply";

/**
 * CR-56 admin (docs/sql/0141): wave forecast (computed locally from the current settings, no history table),
 * crisis-zone table per kind/tier and impact level per event. Reads only while this tab is open, no polling.
 */
const DAY = 86_400_000;

export function SupplyWaveForecast({ rules }: { rules: Record<string, unknown> }) {
  const [hover, setHover] = useState<number | null>(null);
  const now = Date.now();
  const points = useMemo(() => {
    const out: { t: number; w: number }[] = [];
    for (let h = -14 * 24; h <= 28 * 24; h += 3) out.push({ t: now + h * 3_600_000, w: supplyWaveAt(rules, now + h * 3_600_000) });
    return out;
  }, [rules, now]);
  const W = 720, H = 180, L = 40, R = 12, T = 12, B = 26;
  const t0 = points[0]!.t, t1 = points[points.length - 1]!.t;
  const lo = 0.5, hi = 1.05;
  const x = (t: number) => L + ((t - t0) / (t1 - t0)) * (W - L - R);
  const y = (w: number) => T + ((hi - Math.max(lo, Math.min(hi, w))) / (hi - lo)) * (H - T - B);
  const path = points.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.w).toFixed(1)}`).join("");
  const mean = points.filter((p) => p.t >= now).reduce((s, p) => s + p.w, 0) / points.filter((p) => p.t >= now).length;
  const hp = hover !== null ? points[hover] : null;
  return (
    <figure className="mt-4">
      <figcaption className="text-sm text-muted-foreground">
        Demand wave (before crisis penalties): 14 days back, 28 days ahead. Now {Math.round(supplyWaveAt(rules, now) * 100)}%,
        next 28 days average {Math.round(mean * 100)}%.
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} className="mt-2 w-full max-w-3xl" role="img" aria-label="Demand wave forecast"
        onPointerLeave={() => setHover(null)}
        onPointerMove={(e) => {
          const box = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
          const px = ((e.clientX - box.left) / box.width) * W;
          const t = t0 + ((px - L) / (W - L - R)) * (t1 - t0);
          setHover(Math.max(0, Math.min(points.length - 1, Math.round((t - t0) / (3 * 3_600_000)))));
        }}>
        {[0.6, 0.8, 1].map((g) => (
          <g key={g}>
            <line x1={L} x2={W - R} y1={y(g)} y2={y(g)} className="stroke-border" strokeWidth={1} />
            <text x={L - 6} y={y(g) + 3} textAnchor="end" className="fill-muted-foreground text-[10px]">{Math.round(g * 100)}%</text>
          </g>
        ))}
        {[-14, -7, 0, 7, 14, 21, 28].map((d) => (
          <text key={d} x={x(now + d * DAY)} y={H - 8} textAnchor="middle" className="fill-muted-foreground text-[10px]">
            {d === 0 ? "now" : `${d > 0 ? "+" : ""}${d} d`}
          </text>
        ))}
        <line x1={x(now)} x2={x(now)} y1={T} y2={H - B} className="stroke-muted-foreground" strokeDasharray="3 3" strokeWidth={1} />
        <path d={path} fill="none" className="stroke-amber" strokeWidth={2} strokeLinejoin="round" />
        {hp && (
          <g pointerEvents="none">
            <line x1={x(hp.t)} x2={x(hp.t)} y1={T} y2={H - B} className="stroke-muted-foreground" strokeWidth={1} />
            <circle cx={x(hp.t)} cy={y(hp.w)} r={4} className="fill-amber stroke-background" strokeWidth={2} />
            <text x={Math.min(W - R - 4, x(hp.t) + 8)} y={T + 12} textAnchor={x(hp.t) > W - 160 ? "end" : "start"} className="fill-foreground text-[11px]">
              {new Date(hp.t).toISOString().slice(0, 13).replace("T", " ")}:00 UTC · {Math.round(hp.w * 1000) / 10}%
            </text>
          </g>
        )}
      </svg>
    </figure>
  );
}

const fields = [["radius", "Radius NM", 10], ["out", "Departures", 0.05], ["in", "Arrivals", 0.05], ["cargo", "Cargo", 0.05], ["global", "Network", 0.005]] as const;

export function CrisisKindsEditor({ value, busy, onSave }: { value: unknown; busy: boolean; onSave: (v: CrisisImpactKinds) => Promise<boolean> }) {
  const parsed = crisisImpactKindsSchema.safeParse(value);
  const [draft, setDraft] = useState<CrisisImpactKinds | null>(parsed.success ? parsed.data : null);
  if (!draft) return <p className="mt-4 text-sm text-destructive">Crisis zone table is invalid in the database.</p>;
  const set = (kind: (typeof crisisImpactKinds)[number], f: (typeof fields)[number][0], tier: number, v: number) =>
    setDraft({ ...draft, [kind]: { ...draft[kind], [f]: draft[kind][f].map((x, i) => (i === tier ? v : x)) } });
  return (
    <div className="mt-4 overflow-x-auto">
      <p className="text-sm text-muted-foreground">Factor at the zone core per tier (T1 / T2 / T3); 1 = no effect. EONET volcanoes are always T1. “Network” is the penalty applied to every flight while the event lasts.</p>
      <table className="mt-2 w-full text-xs">
        <thead className="text-left text-muted-foreground">
          <tr><th className="py-2">Event</th>{fields.map(([, label]) => <th key={label}>{label}</th>)}<th>Ash routes</th></tr>
        </thead>
        <tbody>
          {crisisImpactKinds.map((kind) => (
            <tr key={kind} className="border-t border-border">
              <td className="py-2 pr-2 font-medium">{crisisKindLabel[kind]}</td>
              {fields.map(([f, , step]) => (
                <td key={f} className="pr-2">
                  <div className="flex gap-1">
                    {[0, 1, 2].map((tier) => (
                      <Input key={tier} aria-label={`${crisisKindLabel[kind]} ${f} tier ${tier + 1}`} type="number" step={step} min={0}
                        className="readout h-7 w-16 px-1 text-xs" value={draft[kind][f][tier]}
                        onChange={(e) => set(kind, f, tier, Number(e.target.value))} />
                    ))}
                  </div>
                </td>
              ))}
              <td><Switch aria-label={`${crisisKindLabel[kind]} ash routes`} checked={draft[kind].ash} onCheckedChange={(v) => setDraft({ ...draft, [kind]: { ...draft[kind], ash: v } })} /></td>
            </tr>
          ))}
        </tbody>
      </table>
      <Button className="mt-3" size="sm" variant="outline" disabled={busy || JSON.stringify(draft) === JSON.stringify(parsed.success ? parsed.data : null)}
        onClick={() => { const ok = crisisImpactKindsSchema.safeParse(draft); if (!ok.success) { toast.error("Values out of range"); return; } void onSave(ok.data); }}>
        <Save className="h-3.5 w-3.5" />Save zone table
      </Button>
    </div>
  );
}

type AdminImpactRow = { id: string; kind: string; tier: number | null; title: string; status: string; created_at: string; impact_level: number | null; strength: number };

export function CrisisImpactEvents() {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const { data, error } = useQuery({
    queryKey: ["admin-crisis-impacts"],
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      const r = await supabase.rpc("admin_crisis_impacts" as never);
      if (r.error) throw r.error;
      return (r.data ?? []) as unknown as AdminImpactRow[];
    },
  });
  if (error) return <p className="mt-4 text-sm text-amber">Crisis impact controls appear after migration 0141 is deployed.</p>;
  if (!data?.length) return <p className="mt-4 text-sm text-muted-foreground">No crisis events in the last 14 days.</p>;
  return (
    <table className="mt-4 w-full text-sm">
      <thead className="text-left text-xs text-muted-foreground">
        <tr><th className="py-2">Event</th><th>Status</th><th>Strength now</th><th>Impact level</th></tr>
      </thead>
      <tbody>
        {data.map((e) => (
          <tr key={e.id} className="border-t border-border">
            <td className="py-2 pr-2">{crisisKindLabel[e.kind as keyof typeof crisisKindLabel] ?? e.kind} · {e.title}</td>
            <td className="readout text-xs">{e.status}</td>
            <td className="readout text-xs">{Math.round(Number(e.strength) * 100)}%</td>
            <td>
              <select aria-label={`Impact level ${e.title}`} disabled={busy} className="h-8 border border-border bg-panel px-2 text-xs"
                value={e.impact_level === null ? "" : String(e.impact_level)}
                onChange={async (ev) => {
                  setBusy(true);
                  const level = ev.target.value === "" ? null : Number(ev.target.value);
                  const r = await supabase.rpc("crisis_set_impact" as never, { p_id: e.id, p_level: level } as never);
                  setBusy(false);
                  if (r.error) { toast.error(r.error.message); return; }
                  toast.success("Impact level saved");
                  await qc.invalidateQueries({ queryKey: ["admin-crisis-impacts"] });
                  await qc.invalidateQueries({ queryKey: ["supply-zones"] });
                }}>
                <option value="">Default (×1)</option>
                <option value="0">0 · no effect</option>
                <option value="1">1 · half</option>
                <option value="2">2 · ×1</option>
                <option value="3">3 · ×1.5</option>
              </select>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
