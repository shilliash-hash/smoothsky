import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { fromUtcInput, MAINTENANCE_MESSAGE_MAX, maintenanceText, toUtcInput, zulu } from "@/lib/system-maintenance";
import { endMaintenance, getMaintenanceStatus, saveMaintenance } from "@/lib/system-maintenance.functions";

const maintenanceStatusQuery = queryOptions({ queryKey: ["admin-maintenance"], queryFn: () => getMaintenanceStatus(), staleTime: 60_000, refetchOnWindowFocus: false });

/** CR-147: Admin → Site & system → Maintenance. Mounted only while the tab is open; one read, Refresh button, no polling. */
export function AdminMaintenance() {
  const { data, isPending, isError, isFetching, refetch } = useQuery(maintenanceStatusQuery);
  const qc = useQueryClient();
  const save = useServerFn(saveMaintenance);
  const end = useServerFn(endMaintenance);
  const [busy, setBusy] = useState(false);
  const [start, setStart] = useState("");
  const [finish, setFinish] = useState("");
  const [lock, setLock] = useState(false);
  const [message, setMessage] = useState("");
  const win = data?.window ?? null;
  const now = data ? Date.parse(data.now) : 0;
  const winKey = data ? JSON.stringify(win) : null;
  useEffect(() => {
    if (!data) return;
    setStart(win ? toUtcInput(win.starts_at) : "");
    setFinish(toUtcInput(win?.expected_end_at ?? new Date(Date.parse(data.now) + 2 * 3_600_000).toISOString()));
    setLock(!!win?.locked_at);
    setMessage(win?.message ?? "");
    // Only a changed window refills the form: Refresh must not erase what the admin is typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [winKey]);

  async function act(work: () => Promise<unknown>, done: string) {
    if (busy) return;
    setBusy(true);
    try {
      await work();
      await Promise.all([qc.invalidateQueries({ queryKey: maintenanceStatusQuery.queryKey }), qc.invalidateQueries({ queryKey: ["site-settings"] })]);
      toast.success(done);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }
  const startIso = start ? fromUtcInput(start) : null;
  const immediate = !start || (startIso !== null && Date.parse(startIso) <= Date.now());
  function submit() {
    const expectedEndAt = fromUtcInput(finish);
    if (!expectedEndAt || (start && !startIso)) { toast.error("Enter valid UTC dates"); return; }
    // A running window keeps its exact start (the input has only minutes).
    void act(() => save({ data: { startsAt: win?.started ? win.starts_at : startIso, expectedEndAt, lockNow: lock, message } }), immediate && !win?.started ? "Maintenance started, dispatch is closed" : win ? "Maintenance updated" : "Maintenance announced");
  }
  const flights = data?.flights;
  return (
    <div>
      <h2 className="border-b border-border pb-3 text-xl font-semibold">Maintenance (CR-147)</h2>
      <p className="mt-2 text-sm text-muted-foreground">
        Closes dispatch for players while you work on the database or the code. Flights in progress can always finish and settle. Before a planned start players can dispatch only flights that land in time.
        During the work, and 60 minutes after it, interrupted ACARS flights can be resumed and nothing is cancelled automatically. You can dispatch at any time to test. Discord gets a post by itself.
      </p>
      {isError ? <p className="mt-4 text-sm text-amber">Status could not be read. Run migration 0232 (docs/sql/0232_cr147_maintenance_mode.sql) in Supabase, then reload.</p> : null}

      {data ? (
        <div className={`mt-4 rounded-sm border p-4 ${win ? "border-amber/50 bg-amber/10" : "border-border"}`} role="status">
          <p className={`text-sm font-semibold ${win ? "text-amber" : "text-primary"}`}>
            {win ? maintenanceText({ starts_at: win.starts_at, expected_end_at: win.expected_end_at, locked: !!win.locked_at }, now).title : "No maintenance. Dispatch is open."}
          </p>
          {win?.message ? <p className="mt-1 break-words text-sm">{win.message}</p> : null}
          {win ? <p className="mt-1 text-xs text-muted-foreground">{win.started ? `Running since ${zulu(win.starts_at, now)}. Dispatch stays closed until you press End maintenance.` : win.locked_at ? "Dispatch is already closed for everyone." : "Dispatch is open for flights that land before the start."}</p> : null}
        </div>
      ) : null}

      <div className="mt-4 grid gap-4 rounded-sm border border-border p-4 sm:grid-cols-2">
        <div>
          <Label htmlFor="mx-start">Start (UTC)</Label>
          <Input id="mx-start" type="datetime-local" className="mt-1 [color-scheme:dark]" value={start} disabled={busy || !data || win?.started === true} onChange={e => setStart(e.target.value)} />
          <p className="mt-1 text-xs text-muted-foreground">Empty = now. For an outage that has already begun, enter when it began (up to 24 h ago): flights lost since then can be resumed.</p>
        </div>
        <div>
          <Label htmlFor="mx-end">Estimated time of completion (UTC)</Label>
          <Input id="mx-end" type="datetime-local" className="mt-1 [color-scheme:dark]" value={finish} disabled={busy || !data} onChange={e => setFinish(e.target.value)} />
          <p className="mt-1 text-xs text-muted-foreground">Shown to players. Dispatch does not open by itself at this time.</p>
        </div>
        <div className="sm:col-span-2">
          <Label htmlFor="mx-message">Message to players (optional)</Label>
          <Textarea id="mx-message" className="mt-1" rows={2} maxLength={MAINTENANCE_MESSAGE_MAX} value={message} disabled={busy || !data} onChange={e => setMessage(e.target.value)} placeholder="e.g. We are moving to a faster database server." />
          <p className="mt-1 text-xs text-muted-foreground">Shown in the notice on every page and in the Discord post, in English. {message.length}/{MAINTENANCE_MESSAGE_MAX}</p>
        </div>
        {!immediate && !win?.started ? (
          <div className="flex items-center gap-3 sm:col-span-2">
            <Switch id="mx-lock" checked={lock} disabled={busy} onCheckedChange={setLock} />
            <Label htmlFor="mx-lock">Close dispatch for all new flights now, before the start</Label>
          </div>
        ) : null}
        <div className="flex flex-wrap gap-2 sm:col-span-2">
          {immediate && !win?.started ? (
            <AlertDialog>
              <AlertDialogTrigger asChild><Button variant="destructive" disabled={busy || !data}>Start now and close dispatch</Button></AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Start maintenance now?</AlertDialogTitle>
                  <AlertDialogDescription>No player can dispatch a new flight until you press End maintenance. Flights in progress can finish. A post goes to Discord.</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Back</AlertDialogCancel>
                  <AlertDialogAction onClick={submit}>Start maintenance</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          ) : <Button disabled={busy || !data} onClick={submit}>{win ? "Save changes" : "Announce maintenance"}</Button>}
          {win ? (
            <AlertDialog>
              <AlertDialogTrigger asChild><Button variant="outline" disabled={busy}>{win.started ? "End maintenance" : "Cancel maintenance"}</Button></AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>{win.started ? "End maintenance and open dispatch?" : "Cancel the planned maintenance?"}</AlertDialogTitle>
                  <AlertDialogDescription>{win.started ? `Players can dispatch at once. Interrupted flights can be resumed for ${win.resume_grace_min} more minutes.` : "The notice disappears and dispatch has no restrictions."}</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Back</AlertDialogCancel>
                  <AlertDialogAction onClick={() => void act(() => end(), win.started ? "Dispatch is open" : "Maintenance cancelled")}>{win.started ? "End maintenance" : "Cancel maintenance"}</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          ) : null}
        </div>
      </div>

      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-base font-semibold">Flights in progress</h3>
        <Button size="sm" variant="outline" disabled={isFetching} onClick={() => void refetch()}><RefreshCw className="h-4 w-4" />Refresh</Button>
      </div>
      {isPending ? <p className="mt-2 text-sm text-muted-foreground">Loading…</p> : null}
      {flights ? (
        <>
          <p className="mt-2 text-sm text-muted-foreground">
            {flights.en_route} in the air or taxiing, {flights.dispatched} dispatched and not started, {flights.diverted} waiting after a diversion (these can wait through the maintenance).
            {flights.last_landing_at ? ` Last planned landing: ${zulu(flights.last_landing_at, now)}. Pauses can make it later.` : ""}
          </p>
          {flights.list.length ? (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="border-b border-border text-left text-xs text-muted-foreground"><th className="py-2 pr-4">Flight</th><th className="py-2 pr-4">Route</th><th className="py-2 pr-4">Status</th><th className="py-2 pr-4">Planned landing</th><th className="py-2">Last position</th></tr></thead>
                <tbody>{flights.list.map(f => (
                  <tr key={f.id} className="border-b border-border/50">
                    <td className="readout py-2 pr-4">{f.flight_number ?? "—"}</td><td className="readout py-2 pr-4">{f.origin} → {f.destination}</td><td className="py-2 pr-4">{f.status === "EN_ROUTE" ? "En route" : "Dispatched"}</td>
                    <td className="py-2 pr-4">{f.eta ? zulu(f.eta, now) : "—"}</td><td className="py-2">{f.last_position_at ? zulu(f.last_position_at, now) : "—"}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
