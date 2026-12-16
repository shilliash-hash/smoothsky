import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Ban, Inbox, ShieldAlert, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { GRADE_META, formatVs, gradeShares } from "@/lib/career";
import {
  decideApplication,
  dismissPilot,
  getApplicantCareer,
  getCompanyApplications,
  getCompanyPilots,
  liftPilotBan,
  markPilotAlertsSeen,
  setPilotInfluence,
} from "@/lib/pilot.functions";
import { RECRUITMENT_TEXT_MAX } from "@/lib/recruitment-rules";
import { butterSmoothPct, trailTotal, type ApplicationRow, type CompanyPilot, type PilotTrail } from "@/lib/recruitment";

/**
 * CR-58 (docs/sql/0143) owner panel on /profile: pending applications (keyset, 20 per page), the candidate's career card
 * on click only, and the airline's pilots with Dismiss. No polling: 5 min staleTime, refreshed after own actions.
 */
const OWNER_STALE = 5 * 60_000;
const fmtDate = (v: string | null | undefined) =>
  v ? new Date(v).toISOString().slice(0, 10) : "—";

/** CR-76: "no cancels" is silent; anything else is a red one-liner so the owner sees it before enabling influence. */
function TrailNote({ trail }: { trail?: PilotTrail | null | undefined }) {
  if (!trail || trailTotal(trail) === 0) return null;
  return (
    <span className="readout ml-2 inline-flex items-center gap-1 text-xs text-destructive" title="Deliberate cancels, abandoned diverts and invalidated flights across all airlines">
      <ShieldAlert className="h-3 w-3" />
      {trail.cancel_airborne} cancelled · {trail.abandon} abandoned · {trail.invalidated} invalid ({trail.days} d)
    </span>
  );
}

export function PilotApplicationsPanel({ pending, alerts = 0 }: { pending: number; alerts?: number }) {
  const qc = useQueryClient();
  const loadApps = useServerFn(getCompanyApplications);
  const loadPilots = useServerFn(getCompanyPilots);
  const decide = useServerFn(decideApplication);
  const dismiss = useServerFn(dismissPilot);
  const lift = useServerFn(liftPilotBan);
  const setInfluence = useServerFn(setPilotInfluence);
  const markSeen = useServerFn(markPilotAlertsSeen);
  const [card, setCard] = useState<{ pilotId: string; callsign: string | null } | null>(null);
  const [reply, setReply] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [fire, setFire] = useState<CompanyPilot | null>(null);

  const apps = useInfiniteQuery({
    queryKey: ["recruit-applications"],
    queryFn: ({ pageParam }) =>
      loadApps({ data: pageParam ? { beforeTs: pageParam.ts, beforeId: pageParam.id } : {} }),
    initialPageParam: null as { ts: string; id: string } | null,
    getNextPageParam: (last) => last.next,
    staleTime: OWNER_STALE,
    refetchOnWindowFocus: false,
    refetchInterval: false,
  });
  const pilots = useQuery({
    queryKey: ["recruit-pilots"],
    queryFn: () => loadPilots(),
    staleTime: OWNER_STALE,
    refetchOnWindowFocus: false,
    refetchInterval: false,
  });
  const rows = apps.data?.pages.flatMap((p) => p.items) ?? [];
  // CR-76: opening the panel clears the "influence switched off automatically" dot (one write, only when there is something to clear).
  useEffect(() => {
    if (alerts > 0) markSeen().then(() => qc.invalidateQueries({ queryKey: ["company"] })).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alerts]);

  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ["recruit-applications"] }),
      qc.invalidateQueries({ queryKey: ["recruit-pilots"] }),
      qc.invalidateQueries({ queryKey: ["company"] }),
    ]);
  const act = async (key: string, fn: () => Promise<unknown>, ok: string) => {
    if (busy) return;
    setBusy(key);
    try {
      await fn();
      toast.success(ok);
      await refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Action failed");
    } finally {
      setBusy(null);
    }
  };
  const onDecide = (a: ApplicationRow, accept: boolean) =>
    act(
      a.id,
      async () => {
        const r = await decide({
          data: { id: a.id, accept, reply: reply[a.id]?.trim() || undefined },
        });
        if (r.status === "EXPIRED") throw new Error("This application expired after 14 days");
        if (r.status === "WITHDRAWN")
          throw new Error("The pilot is no longer available (contract elsewhere or career change)");
      },
      accept ? `${a.callsign ?? "Pilot"} accepted` : `${a.callsign ?? "Pilot"} rejected`,
    );

  return (
    <div className="mt-6 grid gap-6 lg:grid-cols-2">
      <section aria-label="Pilot applications" className="instrument p-5">
        <p className="flex items-center gap-2 text-xs uppercase text-muted-foreground">
          <Inbox className="h-4 w-4" /> Pilot applications
          {pending > 0 && (
            <span className="readout rounded-sm bg-destructive px-1.5 text-[10px] text-destructive-foreground">
              {pending}
            </span>
          )}
        </p>
        {apps.isPending && (
          <p className="mt-3 text-sm text-muted-foreground">Loading applications…</p>
        )}
        {apps.error && (
          <p role="alert" className="mt-3 text-sm text-destructive">
            Applications unavailable
          </p>
        )}
        {!apps.isPending && rows.length === 0 && (
          <p className="mt-3 text-sm text-muted-foreground">
            No pending applications. Pilots apply from their profile; applications expire after 14
            days.
          </p>
        )}
        <ul className="mt-2 divide-y divide-border">
          {rows.map((a) => {
            const bs = butterSmoothPct(a.butter_smooth, a.graded);
            return (
              <li key={a.id} className="space-y-2 py-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <button
                      type="button"
                      className="font-semibold text-primary underline-offset-2 hover:underline"
                      onClick={() => setCard({ pilotId: a.pilot_id, callsign: a.callsign })}
                    >
                      {a.callsign ?? "Pilot"}
                    </button>
                    <span className="readout ml-2 text-xs">{a.mode}</span>
                    {a.previously_dismissed && (
                      <span className="readout ml-2 text-xs text-destructive">
                        dismissed before
                      </span>
                    )}
                    <TrailNote trail={a.trail} />
                    <div className="readout text-xs text-muted-foreground">
                      {Number(a.hours).toFixed(1)} h · {a.flights} flights ·{" "}
                      {bs === null ? "no ACARS grades" : `${bs}% Butter/Smooth`} · {a.hard} hard ·
                      applied {fmtDate(a.created_at)}
                    </div>
                  </div>
                </div>
                {a.message && (
                  <p className="whitespace-pre-wrap break-words rounded-sm bg-panel px-2 py-1 text-xs">
                    “{a.message}”
                  </p>
                )}
                <Textarea
                  aria-label="Reply to the pilot (optional)"
                  placeholder="Reply (optional, shown to the pilot)"
                  maxLength={RECRUITMENT_TEXT_MAX}
                  rows={1}
                  value={reply[a.id] ?? ""}
                  onChange={(e) => setReply({ ...reply, [a.id]: e.target.value })}
                />
                <div className="flex gap-2">
                  <Button size="sm" disabled={busy !== null} onClick={() => void onDecide(a, true)}>
                    Accept
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy !== null}
                    onClick={() => void onDecide(a, false)}
                  >
                    Reject
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
        {apps.hasNextPage && (
          <Button
            className="mt-2"
            size="sm"
            variant="ghost"
            disabled={apps.isFetchingNextPage}
            onClick={() => void apps.fetchNextPage()}
          >
            {apps.isFetchingNextPage ? "Loading…" : "Older applications"}
          </Button>
        )}
      </section>

      <section aria-label="Airline pilots" className="instrument p-5">
        <p className="flex items-center gap-2 text-xs uppercase text-muted-foreground">
          <Users className="h-4 w-4" /> Our pilots
        </p>
        {pilots.isPending && <p className="mt-3 text-sm text-muted-foreground">Loading pilots…</p>}
        {pilots.data && pilots.data.pilots.length === 0 && (
          <p className="mt-3 text-sm text-muted-foreground">No Roster or Freelance pilots yet.</p>
        )}
        <ul className="mt-2 divide-y divide-border">
          {pilots.data?.pilots.map((p) => (
            <li
              key={`${p.pilot_id}-${p.mode}`}
              className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
            >
              <div>
                <button
                  type="button"
                  className="font-semibold text-primary underline-offset-2 hover:underline"
                  onClick={() => setCard({ pilotId: p.pilot_id, callsign: p.callsign })}
                >
                  {p.callsign ?? "Pilot"}
                </button>
                <span className="readout ml-2 text-xs">{p.mode}</span>
                <TrailNote trail={p.trail} />
                <div className="readout text-xs text-muted-foreground">
                  since {fmtDate(p.since)} · {p.flights_with_us} flights with us · {p.hard_with_us}{" "}
                  hard
                </div>
              </div>
              <div className="flex items-center gap-2">
                <label className="readout flex items-center gap-2 text-xs" title="When on, this pilot's flights raise or lower your airline rating. Applies from the next flight they dispatch. Switches off by itself after a deliberate cancel.">
                  Counts for reputation
                  <Switch
                    checked={p.influence === true}
                    disabled={busy !== null}
                    onCheckedChange={(on) =>
                      act(
                        `inf-${p.pilot_id}`,
                        () => setInfluence({ data: { pilotId: p.pilot_id, on } }),
                        `${p.callsign ?? "Pilot"}: reputation influence ${on ? "on" : "off"}`,
                      )
                    }
                  />
                </label>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy !== null}
                  onClick={() => setFire(p)}
                >
                  Dismiss
                </Button>
              </div>
            </li>
          ))}
        </ul>
        {pilots.data && pilots.data.banned.length > 0 && (
          <>
            <p className="mt-4 flex items-center gap-2 text-xs uppercase text-muted-foreground">
              <Ban className="h-3.5 w-3.5" /> Blocked from applying
            </p>
            <ul className="mt-1 divide-y divide-border">
              {pilots.data.banned.map((b) => (
                <li
                  key={b.pilot_id}
                  className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
                >
                  <div>
                    <span className="font-semibold">{b.callsign ?? "Pilot"}</span>
                    <div className="text-xs text-muted-foreground">
                      {fmtDate(b.banned_at)}
                      {b.reason ? ` · ${b.reason}` : ""}
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy !== null}
                    onClick={() =>
                      void act(
                        `lift-${b.pilot_id}`,
                        () => lift({ data: { pilotId: b.pilot_id } }),
                        "Block lifted",
                      )
                    }
                  >
                    Lift block
                  </Button>
                </li>
              ))}
            </ul>
          </>
        )}
        <p className="mt-3 text-[11px] text-muted-foreground">
          New pilots do not affect your airline rating until you switch them on. Their flights still
          pay out normally. A pilot is switched off automatically after a deliberate cancel or an
          abandoned divert, and a pilot can fly only one airline flight at a time. Dismissal stops
          new reservations and dispatches at once and cancels flights not yet started; flights
          already under way finish on their frozen terms and no longer move your rating.
        </p>
      </section>

      <DismissDialog
        pilot={fire}
        busy={busy !== null}
        onClose={() => setFire(null)}
        onConfirm={(reason, ban) => {
          const p = fire!;
          setFire(null);
          void act(
            `fire-${p.pilot_id}`,
            () => dismiss({ data: { pilotId: p.pilot_id, reason: reason || undefined, ban } }),
            `${p.callsign ?? "Pilot"} dismissed`,
          );
        }}
      />
      <CareerDialog target={card} onClose={() => setCard(null)} />
    </div>
  );
}

function DismissDialog({
  pilot,
  busy,
  onClose,
  onConfirm,
}: {
  pilot: CompanyPilot | null;
  busy: boolean;
  onClose: () => void;
  onConfirm: (reason: string, ban: boolean) => void;
}) {
  const [reason, setReason] = useState("");
  const [ban, setBan] = useState(true);
  return (
    <Dialog
      open={pilot !== null}
      onOpenChange={(o) => {
        if (!o) {
          onClose();
          setReason("");
          setBan(true);
        }
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Dismiss {pilot?.callsign ?? "pilot"}?</DialogTitle>
          <DialogDescription>
            Ends their {pilot?.mode === "ROSTER" ? "Roster contract" : "Freelance access"} now.
            Flights already under way are not affected.
          </DialogDescription>
        </DialogHeader>
        <Textarea
          aria-label="Reason (shown to the pilot)"
          placeholder="Reason (optional, shown to the pilot)"
          maxLength={RECRUITMENT_TEXT_MAX}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={ban} onCheckedChange={(v) => setBan(v === true)} /> Block new
          applications (you can lift it later)
        </label>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            disabled={busy}
            onClick={() => {
              onConfirm(reason.trim(), ban);
              setReason("");
              setBan(true);
            }}
          >
            Dismiss
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Loaded only while open; recent flights keyset (20 per page). */
function CareerDialog({
  target,
  onClose,
}: {
  target: { pilotId: string; callsign: string | null } | null;
  onClose: () => void;
}) {
  const load = useServerFn(getApplicantCareer);
  const q = useInfiniteQuery({
    queryKey: ["recruit-career", target?.pilotId],
    queryFn: ({ pageParam }) =>
      load({
        data: {
          pilotId: target!.pilotId,
          ...(pageParam ? { beforeTs: pageParam.ts, beforeId: pageParam.id } : {}),
        },
      }),
    initialPageParam: null as { ts: string; id: string } | null,
    getNextPageParam: (last) => last.next,
    enabled: target !== null,
    staleTime: 10 * 60_000,
    refetchOnWindowFocus: false,
    refetchInterval: false,
  });
  const first = q.data?.pages[0];
  const s = first?.summary;
  const shares = gradeShares(s?.grades);
  const recent = q.data?.pages.flatMap((p) => p.recent) ?? [];
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{target?.callsign ?? "Pilot"} · career card</DialogTitle>
          <DialogDescription>
            {first
              ? `Based at ${first.home_icao ?? "—"} · ratings T${(first.type_ratings ?? []).join(", T")} · pilot since ${fmtDate(first.since)}`
              : "Loading…"}
          </DialogDescription>
        </DialogHeader>
        {q.error && (
          <p role="alert" className="text-sm text-destructive">
            {q.error instanceof Error ? q.error.message : "Career unavailable"}
          </p>
        )}
        {first?.trail && trailTotal(first.trail) > 0 && (
          <p role="status" className="readout text-xs text-destructive">
            <TrailNote trail={first.trail} />
          </p>
        )}
        {s && (
          <dl className="readout grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
            <div>
              <dt className="text-[11px] uppercase text-muted-foreground">Block hours</dt>
              <dd className="text-xl">{Number(s.hours).toFixed(1)}</dd>
            </div>
            <div>
              <dt className="text-[11px] uppercase text-muted-foreground">Flights (ACARS)</dt>
              <dd className="text-xl">
                {s.flights}{" "}
                <span className="text-sm text-muted-foreground">({s.acars_flights})</span>
              </dd>
            </div>
            <div>
              <dt className="text-[11px] uppercase text-muted-foreground">Avg · best</dt>
              <dd className="text-xl">
                {formatVs(s.avg_vs)}{" "}
                <span className="text-sm text-muted-foreground">· {formatVs(s.best_vs)}</span>
              </dd>
            </div>
            <div>
              <dt className="text-[11px] uppercase text-muted-foreground">Last flight</dt>
              <dd className="text-xl">{fmtDate(s.last_flight_at)}</dd>
            </div>
          </dl>
        )}
        {shares.length > 0 && (
          <p className="readout flex flex-wrap gap-x-3 text-[11px]">
            {shares.map((x) => (
              <span key={x.grade} className={GRADE_META[x.grade].text}>
                {GRADE_META[x.grade].icon} {GRADE_META[x.grade].label} {x.count} ({x.pct}%)
              </span>
            ))}
          </p>
        )}
        {first?.history_with_us && first.history_with_us.length > 0 && (
          <p className="text-xs text-muted-foreground">
            With us:{" "}
            {first.history_with_us
              .map(
                (h) =>
                  `${h.event.toLowerCase().replace("_", " ")}${h.mode ? ` (${h.mode.toLowerCase()})` : ""} ${fmtDate(h.at)}`,
              )
              .join(" · ")}
          </p>
        )}
        {recent.length > 0 && (
          <table className="readout w-full text-xs">
            <thead>
              <tr className="text-left text-muted-foreground">
                <th>Date</th>
                <th>Flight</th>
                <th>Route</th>
                <th>Type</th>
                <th>Landing</th>
              </tr>
            </thead>
            <tbody>
              {recent.map((f) => (
                <tr key={f.flight_id} className="border-t border-border">
                  <td className="py-1">{fmtDate(f.completed_at)}</td>
                  <td>
                    {f.airline ?? ""} {f.flight_number ?? "—"}
                  </td>
                  <td>
                    {f.origin}→{f.destination}
                  </td>
                  <td>{f.aircraft_type ?? "—"}</td>
                  <td className={f.grade ? GRADE_META[f.grade].text : "text-muted-foreground"}>
                    {f.grade
                      ? `${GRADE_META[f.grade].icon} ${formatVs(f.landing_vs)}`
                      : f.acars
                        ? "—"
                        : "web"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {s && s.flights === 0 && (
          <p className="text-sm text-muted-foreground">No completed flights yet.</p>
        )}
        {q.hasNextPage && (
          <Button
            size="sm"
            variant="ghost"
            disabled={q.isFetchingNextPage}
            onClick={() => void q.fetchNextPage()}
          >
            {q.isFetchingNextPage ? "Loading…" : "Older flights"}
          </Button>
        )}
      </DialogContent>
    </Dialog>
  );
}
