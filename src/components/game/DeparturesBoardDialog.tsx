import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Globe2, PlaneTakeoff } from "lucide-react";
import { FidsReadout } from "./FidsReadout";

export type BoardView = "active" | "recent" | "global";
export type BoardTone = "amber" | "mint" | "alert";

/** Pre-normalised row: the dialog never queries, it only renders what the dashboard panel already holds in cache. */
export type DepartureBoardRow = {
  id: string;
  time: string;
  flight: string;
  origin: string;
  destination: string;
  aircraft: string;
  detail: string;
  status: string;
  tone: BoardTone;
  own?: boolean;
};

const toneDot: Record<BoardTone, string> = { amber: "bg-amber", mint: "bg-primary", alert: "bg-destructive" };
const footer: Record<BoardView, string> = { active: "Company operations", recent: "Latest 8 company flights", global: "Global network · Live" };

export function DeparturesBoardDialog({ open, onOpenChange, view, onViewChange, rows, activeCount, globalCount, pending, updatedAt }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  view: BoardView;
  onViewChange: (view: BoardView) => void;
  rows: DepartureBoardRow[];
  activeCount?: number | undefined;
  globalCount?: number | undefined;
  pending: boolean;
  updatedAt: number;
}) {
  const updated = updatedAt ? new Date(updatedAt).toLocaleTimeString("en-GB", { timeZone: "UTC", hour: "2-digit", minute: "2-digit" }) : "--:--";
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className="max-h-[92vh] w-[calc(100vw-1.5rem)] max-w-6xl gap-0 overflow-hidden border-[color:var(--fids-board-edge)] bg-[oklch(0.13_0.005_155)] p-0 text-[color:var(--fids-board-ink)]">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[color:var(--fids-board-edge)] bg-[oklch(0.16_0.006_155)] py-4 pl-5 pr-14">
        <div className="flex items-center gap-3">
          <PlaneTakeoff className="h-5 w-5 text-[color:var(--fids-board-amber)]" aria-hidden="true" />
          <DialogTitle className="readout text-lg font-bold uppercase tracking-[0.12em] text-[color:var(--fids-board-amber)] md:text-xl">Departures</DialogTitle>
          <DialogDescription className="sr-only">Full-size flight board for your company and the global network. Times in UTC.</DialogDescription>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <div role="group" aria-label="Flight board view" className="flex gap-1">
            <Button size="sm" variant={view === "active" ? "secondary" : "ghost"} aria-pressed={view === "active"} onClick={() => onViewChange("active")}>Active {activeCount !== undefined ? `· ${activeCount}` : ""}</Button>
            <Button size="sm" variant={view === "recent" ? "secondary" : "ghost"} aria-pressed={view === "recent"} onClick={() => onViewChange("recent")}>Recent</Button>
            <Button size="sm" variant={view === "global" ? "secondary" : "ghost"} aria-pressed={view === "global"} onClick={() => onViewChange("global")}><Globe2 className="h-3.5 w-3.5" />Global {globalCount !== undefined ? `· ${globalCount}` : ""}</Button>
          </div>
          <span className="readout ml-2 text-[11px] uppercase text-muted-foreground">Updated <span className="text-sm font-bold text-[color:var(--fids-board-amber)]">{updated}</span> UTC</span>
        </div>
      </div>
      <div className="max-h-[calc(92vh-7.5rem)] overflow-auto">
        <div className="min-w-[56rem]">
          <div className="readout grid grid-cols-[7.5rem_11.5rem_7rem_7rem_minmax(8rem,1fr)_minmax(12rem,1.3fr)] gap-4 border-b border-[color:var(--fids-board-edge)] px-5 py-2 text-[11px] uppercase tracking-[0.1em] text-muted-foreground"><span>Time</span><span>Flight</span><span>From</span><span>To</span><span>Aircraft</span><span>Remarks</span></div>
          {pending || rows.length === 0 ? <p className="readout px-5 py-16 text-center text-sm uppercase text-muted-foreground">{pending ? "Loading flight board…" : "No flights on this board"}</p>
            : <ol>{rows.map(row => <li key={row.id} className={`grid grid-cols-[7.5rem_11.5rem_7rem_7rem_minmax(8rem,1fr)_minmax(12rem,1.3fr)] items-center gap-4 border-b border-[oklch(0.2_0.006_155)] px-5 py-2.5 text-lg md:text-xl ${row.own ? "bg-primary/5" : ""}`}>
              <FidsReadout variant="board" flip={open} value={row.time} />
              <FidsReadout variant="board" flip={open} className="fids-amber" value={row.flight} />
              <FidsReadout variant="board" flip={open} value={row.origin} />
              <FidsReadout variant="board" flip={open} value={row.destination} />
              <div className="readout min-w-0 text-sm text-foreground"><p className="truncate">{row.aircraft}{row.own && <span className="ml-1 text-[10px] text-primary">YOU</span>}</p><p className="truncate text-[11px] uppercase text-muted-foreground">{row.detail}</p></div>
              <div className="flex min-w-0 items-center gap-2.5 text-base"><span aria-hidden="true" className={`h-2.5 w-2.5 shrink-0 rounded-full ${toneDot[row.tone]} shadow-[0_0_8px_currentColor]`} /><FidsReadout variant="board" flip={open} className={`fids-${row.tone}`} value={row.status} /></div>
            </li>)}</ol>}
        </div>
      </div>
      <p className="readout flex justify-between gap-3 border-t border-[color:var(--fids-board-edge)] bg-[oklch(0.16_0.006_155)] px-5 py-2.5 text-[10px] uppercase text-muted-foreground"><span>{footer[view]} · UTC</span><span className="hidden sm:inline">Esc to close</span></p>
    </DialogContent>
  </Dialog>;
}
