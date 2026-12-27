import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { maintenancePlanQuery } from "@/lib/fleet";
import type { MaintenancePlan, MaintenancePlanPlace } from "@/lib/fleet.functions";
import { defectLabel, dueLabel, reliabilityAfter, type MaintenanceDueAircraft } from "@/lib/maintenance";
import { formatCr } from "@/lib/rules";

// CR-53 · "MRO · CHECK DUE" tag clipped to a telescopic desk arm under the bottom-left corner of the community board.
// Which aircraft are due comes from the Dashboard caches (maintenanceDue in lib/maintenance: ["fleet-overview"],
// ["economy"], ["operational-board"]), so showing the tag costs no request. Prices and availability per airport come from
// one read-only maintenance_plan RPC (docs/sql/0137), fetched only while the popover is open (staleTime 10 min, no polling).

const ROLE: Record<MaintenancePlanPlace["roles"][number], string> = { HERE: "Here", NEXT: "Next stop", HQ: "HQ", FBO: "FBO" };
const PAPER = { amber: "#fb923c", red: "#f87171" } as const;
const BAND = { amber: "#c2410c", red: "#991b1b" } as const;

/** Cheapest place where the due check can actually be done (ties → HERE first: no ferry needed). */
export function bestPlace(plan: MaintenancePlan | undefined) {
  const ok = (plan?.places ?? []).filter((p) => p.quote?.available);
  return ok.reduce<MaintenancePlanPlace | null>((best, p) => (!best || Number(p.quote!.cost) < Number(best.quote!.cost) ? p : best), null);
}

/** Gunmetal telescopic arm (brass pivot pin): pivot on the board's corner rivet, three sliding tubes, clip at the end. */
function TelescopicArm() {
  return (
    <svg aria-hidden="true" viewBox="0 0 120 70" className="pointer-events-none absolute -left-4 -top-3 h-[70px] w-[120px] drop-shadow-[0_3px_3px_rgba(0,0,0,0.55)]">
      <defs>
        <linearGradient id="cr53-tube" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#7d8883" />
          <stop offset="0.45" stopColor="#3d4643" />
          <stop offset="1" stopColor="#1c2321" />
        </linearGradient>
      </defs>
      <g transform="rotate(34 12 12)">
        <rect x="12" y="7.5" width="44" height="9" rx="2" fill="url(#cr53-tube)" stroke="#0d1211" strokeWidth="0.8" />
        <rect x="53" y="9" width="38" height="6" rx="1.5" fill="url(#cr53-tube)" stroke="#0d1211" strokeWidth="0.8" />
        <rect x="88" y="10" width="26" height="4" rx="1.5" fill="url(#cr53-tube)" stroke="#0d1211" strokeWidth="0.8" />
        <rect x="52" y="6.5" width="4" height="11" rx="1" fill="#1c2321" />
        <rect x="87" y="8" width="3" height="8" rx="1" fill="#1c2321" />
      </g>
      <circle cx="12" cy="12" r="9" fill="#33403b" stroke="#0d1211" strokeWidth="1.2" />
      <circle cx="12" cy="12" r="3.2" fill="#a08a5c" />
    </svg>
  );
}

function PlanDetails({ due, plan, isPending, error, onShowInFleet }: { due: MaintenanceDueAircraft; plan: MaintenancePlan | undefined; isPending: boolean; error: Error | null; onShowInFleet: (id: string) => void }) {
  const best = bestPlace(plan);
  const here = plan?.places.find((p) => p.roles.includes("HERE"));
  const hereViaPublicBay = !here?.quote?.available && !!here?.guest_bays?.some((g) => g.quote.available);
  const ferry = best && !hereViaPublicBay && !best.roles.includes("HERE") && due.status === "AVAILABLE" && (!here?.quote?.available || Number(best.quote!.cost) < Number(here.quote.cost)) ? best : null;
  const mechanic = here?.mechanic;
  return (
    <div>
      <p className="readout text-[11px] text-[#7c2d12]">{due.registration} · {due.typeLabel} · {due.ownership === "OWNED" ? "OWNED" : "LEASED"}</p>
      <p className="mt-0.5 text-base font-semibold leading-tight">{dueLabel(due)}</p>
      {due.grounded && <p className="mt-1 rounded bg-[#991b1b] px-2 py-1 text-xs font-semibold text-[#fff7ed]">GROUNDED · empty ferry flights only until the {due.grounded.kind}-check is done (+{Math.round(due.surchargePct * 100)}% on the price while grounded).</p>}
      {!due.grounded && due.zone === "OVERDUE" && <p className="mt-1 rounded bg-[#fdba74] px-2 py-1 text-xs font-semibold text-[#7c2d12]">OVERDUE by {due.over} FH · +{Math.round(due.surchargePct * 100)}% on the price, grounded after the grace window.</p>}
      {plan?.enforce_from && new Date(plan.enforce_from).getTime() > Date.now() && due.zone !== "OK" && <p className="mt-1 text-xs text-[#7c4a24]">Overdue penalties start {new Date(plan.enforce_from).toLocaleDateString("en-US")}.</p>}
      <p className="mt-0.5 text-xs text-[#5f3a1c]">
        {due.nextIcao ? `In flight to ${due.nextIcao} · this leg ${due.legHours} FH` : `On the ground at ${due.location_icao}`}
        {due.kind === "C" ? " · also resets the A-check" : due.kind === "D" ? " · resets A and C" : ""}
      </p>
      {due.reason === "DEFECT" && (
        <div className="mt-1.5 text-xs text-[#5f3a1c]">
          <p>Not a scheduled check: the next A-check is due in {due.remaining} FH. Reliability below 50% or a hard landing opened a defect.</p>
          {due.reliability != null && <p className="mt-1">Reliability after repair: A-check {reliabilityAfter("A", due.reliability)}% · Fly-in Mechanic {reliabilityAfter("MECHANIC", due.reliability)}% · C-check {reliabilityAfter("C", due.reliability)}%.</p>}
          {due.defect === "MINOR_DEFECT" && <p className="mt-1">Left open for 10 FH it becomes a major defect (empty ferry flights only).</p>}
          <p className="mt-1.5 font-semibold">A-check prices (the cheapest check that clears the defect):</p>
        </div>
      )}
      {isPending ? <p className="mt-3 text-xs">Pricing the check…</p> : error ? <p className="mt-3 text-xs text-[#991b1b]">{error.message}</p> : plan && (
        <table className="mt-2.5 w-full text-xs">
          <tbody>
            {plan.places.flatMap((p) => {
              const q = p.quote;
              const rows = [
                <tr key={p.icao} className={`border-t border-[#fdba74] ${best?.icao === p.icao ? "font-semibold" : ""}`}>
                  <td className="py-1 pr-2"><span className="readout">{p.icao}</span> <span className="text-[#7c4a24]">{p.roles.map((r) => ROLE[r]).join(" · ")}</span></td>
                  <td className={`readout py-1 pr-2 text-right ${q && !q.available ? "text-[#a8896b] line-through" : ""}`}>{q ? formatCr(q.cost) : "—"}</td>
                  <td className="py-1 text-right">
                    {!q ? "" : q.available
                      ? <span className="text-[#166534]">✓{q.fbo_bay ? ` bay −${Math.round((1 - Number(q.cost) / Number(q.base_cost) / (1 + Number(q.surcharge_pct ?? 0))) * 100)}%` : ""}{Number(q.surcharge_pct ?? 0) > 0 ? <span className="text-[#991b1b]"> +{Math.round(Number(q.surcharge_pct) * 100)}%</span> : ""}</span>
                      : <span className="text-[#991b1b]">✗ needs level {q.required_level} (here {q.airport_level})</span>}
                  </td>
                </tr>,
              ];
              for (const g of p.guest_bays ?? []) rows.push(
                <tr key={`${p.icao}-${g.fob_id}`} className="border-t border-dotted border-[#fdba74] text-[#5f3a1c]">
                  <td className="py-1 pr-2 pl-3"><span className="readout">{p.icao}</span> Public bay · {g.company}</td>
                  <td className={`readout py-1 pr-2 text-right ${g.quote.available ? "" : "text-[#a8896b] line-through"}`}>{formatCr(g.quote.cost)}</td>
                  <td className="py-1 text-right">{g.quote.available ? <span className="text-[#166534]">✓ level {g.quote.airport_level}</span> : <span className="text-[#991b1b]">✗ level {g.quote.required_level}</span>}</td>
                </tr>);
              return rows;
            })}
          </tbody>
        </table>
      )}
      {mechanic && <p className="mt-1.5 text-xs text-[#5f3a1c]">Fly-in Mechanic at {here?.icao}: {formatCr(mechanic.cost)} (clears the defect, keeps the timers)</p>}
      {plan && !best && <p className="mt-1.5 text-xs text-[#991b1b]">None of your bases can host this check. Ferry to a larger airport.</p>}
      <p className="mt-1.5 text-[11px] text-[#7c4a24]">Same price at every airport; only your own FBO Maintenance Bay is cheaper. A public bay of another company adds +1 airport level at the catalogue price. Airport size limits which checks are possible.</p>
      <div className="mt-2.5 flex gap-2">
        <button type="button" onClick={() => onShowInFleet(due.id)} className="flex-1 rounded bg-[#13221b] px-3 py-2 text-center text-sm font-semibold text-[#f0c060] hover:bg-[#1b2e25]">
          Show in Fleet
        </button>
        {ferry && (
          <Link to="/dispatch" search={{ aircraft: due.id, destination: ferry.icao }} className="flex-1 rounded bg-[#13221b] px-3 py-2 text-center text-sm font-semibold text-[#f0c060] hover:bg-[#1b2e25]">
            Ferry to {ferry.icao}
          </Link>
        )}
      </div>
    </div>
  );
}

function TagPopover({ due, onShowInFleet, children }: { due: MaintenanceDueAircraft[]; onShowInFleet: (id: string) => void; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState<string | null>(null);
  const current = due.find((d) => d.id === pick) ?? due[0]!;
  const plan = useQuery(maintenancePlanQuery(current.id, open));
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent align="start" className="w-[min(380px,calc(100vw-2rem))] border-[#c2410c] bg-[#fff7ed] p-4 text-[#2b1406]">
        {due.length > 1 && (
          <div className="mb-2.5 flex flex-wrap gap-1.5" role="group" aria-label="Aircraft due for maintenance">
            {due.map((d) => (
              <button key={d.id} type="button" aria-pressed={d.id === current.id} onClick={() => setPick(d.id)}
                className={`readout rounded-sm px-1.5 py-0.5 text-[11px] ${d.id === current.id ? "bg-[#13221b] text-[#f0c060]" : d.tone === "red" ? "bg-[#fecaca] text-[#7f1d1d]" : "bg-[#fed7aa] text-[#7c2d12]"}`}>
                {d.registration} · {d.reason === "CHECK" ? d.kind : "Defect"}
              </button>
            ))}
          </div>
        )}
        <PlanDetails due={current} plan={plan.data} isPending={plan.isPending} error={plan.error} onShowInFleet={(id) => { setOpen(false); onShowInFleet(id); }} />
      </PopoverContent>
    </Popover>
  );
}

/** CR-122: an open defect with no check coming up is not a "check due". */
const topic = (d: MaintenanceDueAircraft) => (d.reason === "CHECK" ? `${d.kind}-check` : d.defect === "MINOR_DEFECT" ? "Defect" : "Repair");

/** Second line of the tag (the check kind is already in the title). */
function faceLine(d: MaintenanceDueAircraft) {
  if (d.defect === "AOG") return "AOG · grounded";
  if (d.defect === "MAJOR_DEFECT") return "Major defect · ferry only";
  if (d.grounded) return `${d.grounded.kind}-check +${d.grounded.over.toLocaleString("en-US")} FH · ferry only`;
  if (d.reason === "DEFECT") return defectLabel(d);
  const h = d.remainingAfterLeg;
  return h <= 0 ? `Overdue ${Math.abs(h).toLocaleString("en-US")} FH` : `${h.toLocaleString("en-US")} FH left${d.legHours > 0 ? " after landing" : ""}`;
}

function TagFace({ due }: { due: MaintenanceDueAircraft[] }) {
  const top = due[0]!;
  const red = due.some((d) => d.tone === "red");
  return (
    <>
      <span className="flex items-center justify-between px-2.5 py-0.5 text-[10px] font-bold tracking-[0.08em] text-[#fff7ed]" style={{ background: BAND[red ? "red" : "amber"] }}>
        <span>{due.some((d) => d.grounded) ? "MRO · GROUNDED / AOG" : red ? "MRO · OVERDUE / AOG" : top.reason === "DEFECT" ? "MRO · DEFECT" : "MRO · CHECK DUE"}</span>
        {due.length > 1 && <span className="readout">1 / {due.length}</span>}
      </span>
      <span className="block px-2.5 pb-2 pt-1.5">
        <span className="readout block truncate text-sm font-bold">{top.registration} · {top.typeLabel} · {topic(top)}</span>
        <span className="block truncate text-[11px]">{faceLine(top)} · {top.nextIcao ? `→ ${top.nextIcao}` : `at ${top.location_icao}`}</span>
        <span className="block truncate text-[11px] font-semibold underline-offset-2 group-hover:underline">{top.reason === "DEFECT" ? "How to repair it? Open" : "Where is it cheaper? Open"}</span>
        {due.length > 1 && <span className="block truncate text-[10px] text-[#7c2d12]">+{due.length - 1} more · {due.slice(1, 3).map((d) => `${d.registration} ${d.reason === "CHECK" ? d.kind : "defect"}`).join(", ")}</span>}
      </span>
    </>
  );
}

/** Empty, slightly closed bulldog clip at the end of the arm: waiting for a warning to pin. */
function EmptyClip() {
  return (
    <span aria-hidden="true" className="pointer-events-none absolute left-[64px] top-[34px] block h-[30px] w-[26px] -rotate-[4deg]">
      <span className="absolute left-0 top-0 h-[28px] w-[7px] rounded-[2px] border border-[#0d1211] bg-gradient-to-b from-[#56615d] to-[#1c2321]" />
      <span className="absolute left-[5px] top-[2px] h-[24px] w-[3px] rounded-[1px] bg-[#0d1211]" />
      <span className="absolute left-[7px] top-[3px] h-[22px] w-[5px] rounded-r-[2px] bg-gradient-to-b from-[#6b7773] to-[#1c2321]" />
    </span>
  );
}

/** lg+: the telescopic arm always hangs from the board's bottom-left corner; a tag is clipped on only when a check is due. */
export function MaintenanceTag({ due, onShowInFleet, onHover }: { due: MaintenanceDueAircraft[]; onShowInFleet: (id: string) => void; onHover?: (id: string | null) => void }) {
  const red = due.some((d) => d.tone === "red");
  return (
    <div className="absolute left-0 top-full z-20 hidden lg:block">
      <TelescopicArm />
      {due.length === 0 ? <EmptyClip /> : (
      <TagPopover due={due} onShowInFleet={onShowInFleet}>
        <button
          type="button"
          aria-haspopup="dialog"
          aria-label={`Maintenance due: ${due.map((d) => `${d.registration} ${dueLabel(d)}`).join("; ")}`}
          onMouseEnter={() => onHover?.(due[0]!.id)}
          onMouseLeave={() => onHover?.(null)}
          className="group relative ml-[70px] mt-[18px] block w-[236px] -rotate-[3deg] cursor-pointer text-left text-[#2b1406] shadow-[0_5px_10px_rgba(0,0,0,0.45)] transition-[rotate,box-shadow] hover:rotate-0 hover:shadow-[0_8px_16px_rgba(0,0,0,0.5)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary motion-reduce:transition-none"
          style={{ background: PAPER[red ? "red" : "amber"] }}
        >
          {/* bulldog clip at the end of the arm */}
          <span aria-hidden="true" className="absolute -left-2 top-3 h-7 w-3.5 rounded-[2px] border border-[#0d1211] bg-gradient-to-b from-[#56615d] to-[#1c2321]" />
          <TagFace due={due} />
        </button>
      </TagPopover>
      )}
    </div>
  );
}

/** Below lg (single column) the arm has nowhere to hang: a plain strip above the Fleet heading instead. */
export function MaintenanceStrip({ due, onShowInFleet }: { due: MaintenanceDueAircraft[]; onShowInFleet: (id: string) => void }) {
  if (due.length === 0) return null;
  const red = due.some((d) => d.tone === "red");
  return (
    <TagPopover due={due} onShowInFleet={onShowInFleet}>
      <button type="button" aria-haspopup="dialog" className="mb-3 block w-full rounded-sm text-left text-[#2b1406] shadow lg:hidden" style={{ background: PAPER[red ? "red" : "amber"] }}>
        <TagFace due={due} />
      </button>
    </TagPopover>
  );
}
