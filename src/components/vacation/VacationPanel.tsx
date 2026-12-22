import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Palmtree } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { endVacationEarly, startVacation } from "@/lib/vacation.functions";
import { vacationQuery } from "@/lib/vacation-query";

const fmt = (iso: string | null) => (iso ? new Date(iso).toISOString().slice(0, 16).replace("T", " ") + " UTC" : "—");

/** CR-30 Company Vacation Mode (60-day annual pool). No polling: reads once, refreshes after actions. */
export function VacationPanel({ compact = false, freelancer = false, minDays = 1, nextAt = null }: { compact?: boolean; freelancer?: boolean; minDays?: number; nextAt?: string | null }) {
  const qc = useQueryClient();
  const start = useServerFn(startVacation);
  const end = useServerFn(endVacationEarly);
  const status = useQuery(vacationQuery);
  const [days, setDays] = useState(7);
  const title = freelancer ? "Account freeze" : "Company Vacation Mode";
  const waiting = !!nextAt && Date.parse(nextAt) > Date.now();
  const done = (msg: string) => { toast.success(msg); void qc.invalidateQueries(); };
  const startM = useMutation({ mutationFn: () => start({ data: { days } }), onSuccess: () => done(`Vacation started for ${days} day(s). Lease payments and FBO upkeep are frozen.`), onError: (e: Error) => toast.error(e.message) });
  const endM = useMutation({ mutationFn: () => end(), onSuccess: () => done("Welcome back! Contract due dates were shifted by your vacation time."), onError: (e: Error) => toast.error(e.message) });
  const v = status.data;
  if (status.isLoading) return <section className="border border-border bg-panel p-4 text-sm text-muted-foreground">Loading vacation status…</section>;
  if (status.error) return <section className="border border-border bg-panel p-4 text-sm text-muted-foreground">Vacation mode is not available yet.</section>;
  if (!v) return null;
  const remaining = v.days_remaining;
  return (
    <section aria-label={title} className={`border bg-panel p-4 ${v.active ? "border-amber/60" : "border-border"}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="readout flex items-center gap-2 text-xs uppercase text-amber"><Palmtree className="h-4 w-4" />{title} ({v.pool_days}-Day Annual Pool)</p>
        <span className="readout text-xs text-muted-foreground">{remaining}/{v.pool_days} days left in {v.year}</span>
      </div>
      {v.active ? (
        <div role="status" className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-sm border border-amber/60 bg-amber/10 p-3 text-sm text-amber">
          <span><strong>Vacation active</strong> until {fmt(v.ends_at)}. Lease payments and FBO upkeep are frozen and dispatch is blocked. Contract dates shift by the real time away when you return.</span>
          <Button size="sm" variant="outline" disabled={endM.isPending} onClick={() => endM.mutate()}>End Vacation Early</Button>
        </div>
      ) : compact ? (
        <p className="mt-2 text-xs text-muted-foreground">Not on vacation. Plan a break from Profile → Company Vacation Mode.</p>
      ) : (
        <form className="mt-3 flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); startM.mutate(); }}>
          <label className="text-xs uppercase text-muted-foreground">Days
            <Input type="number" min={minDays} max={remaining} value={days} onChange={(e) => setDays(Math.max(minDays, Math.min(remaining, Number(e.target.value) || minDays)))} className="readout mt-1 w-24" />
          </label>
          <Button type="submit" disabled={remaining < minDays || waiting || startM.isPending}>{freelancer ? "Freeze account" : "Start vacation"}</Button>
          <p className="basis-full text-xs text-muted-foreground">Requires no active flights. Weekly lease payments and FBO upkeep stop immediately; used days are deducted (rounded up) when you return.{freelancer && <> The shortest freeze is {minDays} days and it also pauses your flights for airlines.{waiting && ` Next freeze from ${fmt(nextAt)}.`}</>}</p>
        </form>
      )}
    </section>
  );
}
