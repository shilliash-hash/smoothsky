import { useState, type CSSProperties } from "react";
import { useQuery } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { acarsDailyReportQuery, isPrintable, markReportRead, previousUtcDay, readReportDay, reportDate, telexLines } from "@/lib/acars-daily-report";
import { useUnitPreferences } from "@/lib/unit-preferences";

// CR-120 · Cockpit ACARS printer under the bottom-right corner of the community board. The day is worked out on render: no timer, no
// polling (see lib/acars-daily-report). The paper hangs in the gap between the "Transaction history" title and its filter.

/** Torn edge: a zigzag along the bottom, `teeth` wide and `depth` px high. */
function tornEdge(teeth: number, depth: number): CSSProperties {
  const points = Array.from({ length: teeth * 2 + 1 }, (_, i) => `${100 - (i * 100) / (teeth * 2)}% ${i % 2 ? "100%" : `calc(100% - ${depth}px)`}`);
  return { clipPath: `polygon(0 0, 100% 0, ${points.join(", ")})` };
}
const STRIP_EDGE = tornEdge(9, 4);
const SHEET_EDGE = tornEdge(26, 8);
const PAPER = "#f6f3e6";

export function AcarsPrinter({ companyId }: { companyId: string }) {
  const { data } = useQuery(acarsDailyReportQuery(companyId, previousUtcDay()));
  const [units] = useUnitPreferences();
  const [open, setOpen] = useState(false);
  const [torn, setTorn] = useState<string | null>(null);
  const report = isPrintable(data) ? data : null;
  const unread = !!report && torn !== report.day && readReportDay(companyId) !== report.day;
  const tearOff = () => {
    if (!report) return;
    markReportRead(companyId, report.day);
    setTorn(report.day);
    setOpen(false);
  };
  const label = !report ? "ACARS printer: no report" : unread ? `ACARS printer: new report for ${reportDate(report.day)} UTC` : `ACARS printer: reprint the report for ${reportDate(report.day)} UTC`;

  return (
    <div className="relative z-20 ml-auto mr-2 mt-3 w-[150px] lg:absolute lg:right-6 lg:top-full lg:m-0 lg:-mt-2.5 lg:w-[104px] xl:w-[150px]">
      <button
        type="button"
        aria-haspopup="dialog"
        aria-label={label}
        title={report ? (unread ? "New ACARS report" : "Reprint last report") : "No ACARS report today"}
        disabled={!report}
        onClick={() => setOpen(true)}
        className="group block w-full text-left enabled:cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
      >
        <span aria-hidden="true" className="relative z-10 block h-[38px] rounded-[4px] border border-[#0d1211] bg-gradient-to-b from-[#4a524e] via-[#2b3532] to-[#1c2321] shadow-[0_4px_8px_rgba(0,0,0,0.5)]">
          <span className="absolute left-1.5 top-1.5 h-1 w-1 rounded-full bg-[#7d8883]" />
          <span className="absolute right-1.5 top-1.5 h-1 w-1 rounded-full bg-[#7d8883]" />
          <span className="readout absolute left-4 top-1 text-[9px] font-semibold tracking-[0.14em] text-[#c9d3cf]">ACARS</span>
          <span className={`absolute right-4 top-[7px] h-1.5 w-1.5 rounded-full ${unread ? "bg-amber shadow-[0_0_6px_1px_var(--amber)]" : "bg-[#0d1211]"}`} />
          <span className="absolute inset-x-3 bottom-[5px] h-[7px] rounded-[2px] bg-[#070a09] shadow-[inset_0_1px_2px_#000]" />
        </span>
        {unread && (
          <span aria-hidden="true" className="relative z-10 mx-auto -mt-[9px] block w-[calc(100%-34px)] overflow-hidden">
            <span
              className="readout block h-[46px] px-2 pt-2.5 text-[8px] leading-[10px] text-[#3a4038] duration-1000 animate-in slide-in-from-top-full group-hover:brightness-105 motion-reduce:animate-none"
              style={{ ...STRIP_EDGE, background: `linear-gradient(#8f8b7c, ${PAPER} 9px)` }}
            >
              <span className="block truncate font-semibold">{reportDate(report.day)}</span>
              <span className="block truncate">DAILY RPT</span>
            </span>
          </span>
        )}
      </button>

      {report && (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent className="block w-auto max-w-[calc(100vw-1.5rem)] border-0 bg-transparent p-0 shadow-none sm:max-w-none [&>button.absolute]:text-[#1d2420]">
            <div className="drop-shadow-[0_12px_18px_rgba(0,0,0,0.6)]">
              <div className="readout max-h-[70vh] overflow-y-auto px-6 pb-9 pt-7 text-[11px] leading-[1.55] text-[#1d2420] sm:text-[13px]" style={{ ...SHEET_EDGE, background: PAPER }}>
                <DialogTitle className="readout text-[length:inherit] font-semibold leading-[inherit] tracking-normal">SMOOTHSKY ACARS</DialogTitle>
                <DialogDescription className="text-[length:inherit] text-[#1d2420]">DAILY REPORT {reportDate(report.day)} UTC</DialogDescription>
                <pre className="mt-2 border-t border-dashed border-[#1d2420]/50 pt-3 font-[inherit]">{telexLines(report, units).join("\n")}</pre>
                <p className="mt-3 border-t border-dashed border-[#1d2420]/50 pt-2">END OF MESSAGE</p>
              </div>
            </div>
            <button type="button" onClick={unread ? tearOff : () => setOpen(false)} className="mx-auto mt-3 block rounded bg-[#13221b] px-5 py-2.5 text-sm font-semibold text-[#f0c060] hover:bg-[#1b2e25] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
              {unread ? "Tear off" : "Close"}
            </button>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
