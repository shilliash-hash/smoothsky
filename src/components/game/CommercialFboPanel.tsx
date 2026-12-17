import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Store } from "lucide-react";
import { Button } from "@/components/ui/button";
import { setFboCommercialTier } from "@/lib/commercial-fbo.functions";
import { COMMERCIAL_TIER_NAMES, fboCommercialSummaryQuery, paybackWeeks, upgradeBlock, upgradeCost, type CommercialWindow } from "@/lib/commercial-fbo";
import { displayTerminology } from "@/lib/display-terminology";
import { formatCr } from "@/lib/rules";

const pct = (v: number) => `${Math.round(v * 1000) / 10}%`;
function Window({ label, w }: { label: string; w: CommercialWindow }) {
  return <p className="readout">{label}: {w.movements} guest movements · {w.guests} airlines · earned {formatCr(w.earned)} ({formatCr(w.pending)} pending){w.cut > 0 ? ` · ${formatCr(w.cut)} over the limits` : ""}</p>;
}

/**
 * CR-45: Commercial services of one FBO. Collapsed by default; the summary (one RPC, ~1.5 KB) loads only when the owner opens it,
 * staleTime 5 min, no polling. The current tier comes with the bases list the page already holds.
 */
export function CommercialFboPanel({ base, tier, balance, blocked }: { base: string; tier: number; balance: number; blocked: boolean }) {
  const qc = useQueryClient();
  const change = useServerFn(setFboCommercialTier);
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const summary = useQuery(fboCommercialSummaryQuery(base, open));
  const s = summary.data;
  async function run(next: number) {
    setBusy(true);
    try {
      const r = await change({ data: { base, tier: next } });
      toast.success(next > tier ? `Commercial services: ${COMMERCIAL_TIER_NAMES[next]} · ${formatCr(r.cost)}` : `Commercial services: ${COMMERCIAL_TIER_NAMES[next]}`);
      setTarget(null);
      await Promise.all([qc.invalidateQueries({ queryKey: ["bases"] }), qc.invalidateQueries({ queryKey: ["fbo-commercial", base] })]);
    } catch (e) { toast.error(displayTerminology(e instanceof Error ? e.message : "Change failed")); }
    finally { setBusy(false); }
  }
  return <div className="mt-4 border-t border-border pt-3 text-xs">
    <button type="button" className="flex w-full items-center justify-between gap-2 text-left text-sm" aria-expanded={open} onClick={() => setOpen(o => !o)}>
      <span className="flex items-center gap-2"><Store className="h-4 w-4" aria-hidden />Commercial services</span>
      <span className="readout text-xs text-muted-foreground">{tier > 0 ? `T${tier} · ${COMMERCIAL_TIER_NAMES[tier]}` : "Private"}</span>
    </button>
    {open && (summary.isPending ? <p className="mt-2 text-muted-foreground">Loading…</p>
      : summary.error ? <p role="alert" className="mt-2 text-destructive">{displayTerminology(summary.error.message)}</p>
      : s && <div className="mt-2 space-y-2">
        <p className="text-muted-foreground">Other airlines that fly through {s.airport} pay their usual fees; a share of those fees goes to you instead of the airport. Only settled ACARS flights of at least {s.min_nm} NM with payload count; payouts arrive once a day after {s.hold_hours} h.{s.competitors > 0 ? ` ${s.competitors} other commercial FBO${s.competitors === 1 ? "" : "s"} here share the traffic by tier.` : ""}</p>
        {s.potential && <p className="readout">Last {s.potential.days} days here: {s.potential.movements} rival movements by {s.potential.guests} airline{s.potential.guests === 1 ? "" : "s"}. Open only where other airlines visit regularly: upkeep is paid every week, visits or not.</p>}
        {!s.enabled && <p className="text-amber">Commercial services are not open yet.</p>}
        {s.tier > 0 && !s.hosting && <p className="text-amber">Not hosting right now (vacation, closing, or a requirement of the tier is missing).</p>}
        {s.effective_tier < s.tier && s.effective_tier > 0 && <p className="text-amber">Working as T{s.effective_tier} until the missing requirement is back.</p>}
        <ul className="space-y-1">{s.tiers.map(t => {
          const cost = upgradeCost(s, t.tier); const why = upgradeBlock(s, t.tier);
          return <li key={t.tier} className={`rounded border p-2 ${t.tier === s.tier ? "border-primary" : "border-border"}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="readout">T{t.tier} · {COMMERCIAL_TIER_NAMES[t.tier]}</span>
              <span className="readout text-muted-foreground">{pct(t.rate)} of fees{t.fuel_rate > 0 ? ` · ${pct(t.fuel_rate)} of fuel` : ""} · cap {formatCr(t.weekly_cap)}/week · upkeep {formatCr(t.weekly_upkeep)}/week</span>
            </div>
            {s.potential && (() => { const est = s.potential.per_week[t.tier - 1] ?? 0; const pb = paybackWeeks(t.setup_step, est, t.weekly_upkeep);
              return <p className={`mt-1 ${est > t.weekly_upkeep ? "text-primary" : "text-muted-foreground"}`}>At last month's traffic: ~{formatCr(est)}/week vs {formatCr(t.weekly_upkeep)} upkeep{t.tier > s.tier ? (pb ? ` · step pays back in ~${pb} weeks` : " · would not pay back") : ""}{s.competitors > 0 ? " · before sharing with other FBOs" : ""}</p>; })()}
            {t.tier > s.tier && (why ? <p className="mt-1 text-muted-foreground">{why}</p>
              : <Button size="sm" variant="outline" className="mt-1" disabled={busy || blocked || !s.enabled || Boolean(s.next_change_at) || balance < cost} onClick={() => setTarget(t.tier)}>Upgrade · {formatCr(cost)}</Button>)}
          </li>; })}</ul>
        {target !== null && <div className="flex flex-wrap items-center gap-2">
          <span>{target > s.tier ? `Pay ${formatCr(upgradeCost(s, target))} (non-refundable) for ${COMMERCIAL_TIER_NAMES[target]}?` : `Switch to ${COMMERCIAL_TIER_NAMES[target]}? No refund.`}</span>
          <Button size="sm" disabled={busy} onClick={() => void run(target)}>Confirm</Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => setTarget(null)}>Cancel</Button>
        </div>}
        {s.tier > 0 && target === null && <Button size="sm" variant="ghost" disabled={busy || Boolean(s.next_change_at)} onClick={() => setTarget(s.tier - 1)}>Step down to {COMMERCIAL_TIER_NAMES[s.tier - 1]}</Button>}
        {s.next_change_at && <p className="text-muted-foreground">Next tier change from {new Date(s.next_change_at).toLocaleString("en-US")}.</p>}
        {s.tier > 0 && <div className="text-muted-foreground"><Window label="7 days" w={s.d7} /><Window label="30 days" w={s.d30} /></div>}
      </div>)}
  </div>;
}
