import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Globe2, History, PlaneTakeoff, Users } from "lucide-react";
import { FidsReadout } from "./FidsReadout";
import type { ReactNode } from "react";
import type { BoardTone, BoardView, DepartureBoardRow } from "@/lib/departures-board";

const toneDot: Record<BoardTone, string> = { amber: "bg-amber", mint: "bg-primary", alert: "bg-destructive" };
const footer: Record<BoardView, string> = { active: "Company operations", recent: "Latest 8 company flights", global: "Global network · Live", world: "Last 20 landings · All airlines" };
const columns = "grid-cols-[7.5rem_13rem_7rem_7rem_minmax(8rem,1fr)_minmax(12rem,1.3fr)]";

/**
 * Solari-style departures board. Pure view: callers pass rows they already have cached.
 * Without `onViewChange` the Active/Recent/Global/Recent global tabs are hidden (single-view board, e.g. radar).
 * `connections` (CR-136) adds a tab that is not a flight list: its content brings its own columns and footer.
 * With `onRowSelect` each row becomes a button (e.g. focus the flight on the radar map).
 */
export function DeparturesBoardDialog({ open, onOpenChange, view, onViewChange, rows, activeCount, globalCount, pending, updatedAt, onRowSelect, notice, footerLabel, connections }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  view: BoardView;
  onViewChange?: ((view: BoardView) => void) | undefined;
  rows: DepartureBoardRow[];
  activeCount?: number | undefined;
  globalCount?: number | undefined;
  pending: boolean;
  updatedAt: number;
  onRowSelect?: ((id: string) => void) | undefined;
  notice?: string | undefined;
  footerLabel?: string | undefined;
  connections?: { active: boolean; onSelect: () => void; content: ReactNode } | undefined;
}) {
  const updated = updatedAt ? new Date(updatedAt).toLocaleTimeString("en-GB", { timeZone: "UTC", hour: "2-digit", minute: "2-digit" }) : "--:--";
  const isConnections = !!connections?.active;
  const cells = (row: DepartureBoardRow) => <>
    <FidsReadout variant="board" flip={open} value={row.time} />
    <FidsReadout variant="board" flip={open} className="fids-amber" value={row.flight} />
    <FidsReadout variant="board" flip={open} value={row.origin} />
    <FidsReadout variant="board" flip={open} value={row.destination} />
    <span className="readout block min-w-0 text-left text-sm text-foreground"><span className="block truncate">{row.aircraft}{row.own && <span className="ml-1 text-[10px] text-primary">YOU</span>}</span><span className="block truncate text-[11px] uppercase text-muted-foreground" title={row.detail}>{row.detail}</span></span>
    <span className="flex min-w-0 items-center gap-2.5 text-base"><span aria-hidden="true" className={`h-2.5 w-2.5 shrink-0 rounded-full ${toneDot[row.tone]} shadow-[0_0_8px_currentColor]`} /><FidsReadout variant="board" flip={open} className={`fids-${row.tone}`} value={row.status} /></span>
  </>;
  const rowClass = (row: DepartureBoardRow) => `grid ${columns} w-full items-center gap-4 border-b border-[oklch(0.2_0.006_155)] px-5 py-2.5 text-lg md:text-xl ${row.own ? "bg-primary/5" : ""}`;
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className="max-h-[92vh] w-[calc(100vw-1.5rem)] max-w-6xl gap-0 overflow-hidden border-[color:var(--fids-board-edge)] bg-[oklch(0.13_0.005_155)] p-0 text-[color:var(--fids-board-ink)]">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[color:var(--fids-board-edge)] bg-[oklch(0.16_0.006_155)] py-4 pl-5 pr-14">
        <div className="flex items-center gap-3">
          <PlaneTakeoff className="h-5 w-5 text-[color:var(--fids-board-amber)]" aria-hidden="true" />
          <DialogTitle className="readout text-lg font-bold uppercase tracking-[0.12em] text-[color:var(--fids-board-amber)] md:text-xl">Departures</DialogTitle>
          {!onViewChange && <span className="readout text-sm text-muted-foreground">· {rows.length}</span>}
          <DialogDescription className="sr-only">Full-size flight board. Times in UTC.</DialogDescription>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {onViewChange && <div role="group" aria-label="Flight board view" className="flex flex-wrap gap-1">
            <Button size="sm" variant={view === "active" && !isConnections ? "secondary" : "ghost"} aria-pressed={view === "active" && !isConnections} onClick={() => onViewChange("active")}>Active {activeCount !== undefined ? `· ${activeCount}` : ""}</Button>
            <Button size="sm" variant={view === "recent" && !isConnections ? "secondary" : "ghost"} aria-pressed={view === "recent" && !isConnections} onClick={() => onViewChange("recent")}>Recent</Button>
            <Button size="sm" variant={view === "global" && !isConnections ? "secondary" : "ghost"} aria-pressed={view === "global" && !isConnections} onClick={() => onViewChange("global")}><Globe2 className="h-3.5 w-3.5" />Global {globalCount !== undefined ? `· ${globalCount}` : ""}</Button>
            <Button size="sm" variant={view === "world" && !isConnections ? "secondary" : "ghost"} aria-pressed={view === "world" && !isConnections} title="Last 20 completed flights of all airlines" onClick={() => onViewChange("world")}><History className="h-3.5 w-3.5" />Recent global</Button>
            {connections && <Button size="sm" variant={isConnections ? "secondary" : "ghost"} aria-pressed={isConnections} title="Connecting passengers waiting at every hub" onClick={connections.onSelect}><Users className="h-3.5 w-3.5" />Connections</Button>}
          </div>}
          {!isConnections && <span className="readout ml-2 text-[11px] uppercase text-muted-foreground">Updated <span className="text-sm font-bold text-[color:var(--fids-board-amber)]">{updated}</span> UTC</span>}
        </div>
      </div>
      {isConnections ? connections.content : <>
      {notice && <p role="alert" className="readout border-b border-[color:var(--fids-board-edge)] px-5 py-2 text-xs text-amber">{notice}</p>}
      <div className="max-h-[calc(92vh-7.5rem)] overflow-auto overscroll-contain">
        <div className="min-w-[58rem]">
          <div className={`readout sticky top-0 z-10 grid ${columns} gap-4 border-b border-[color:var(--fids-board-edge)] bg-[oklch(0.13_0.005_155)] px-5 py-2 text-[11px] uppercase tracking-[0.1em] text-muted-foreground`}><span>Time</span><span>Flight</span><span>From</span><span>To</span><span>Aircraft</span><span>Remarks</span></div>
          {pending || rows.length === 0 ? <p className="readout px-5 py-16 text-center text-sm uppercase text-muted-foreground">{pending ? "Loading flight board…" : "No flights on this board"}</p>
            : <ol>{rows.map(row => <li key={row.id}>{onRowSelect
              ? <button type="button" className={`${rowClass(row)} text-left transition-colors hover:bg-primary/10 focus-visible:bg-primary/10 focus-visible:outline-none`} aria-label={`Show ${row.flight.trim()} ${row.origin} to ${row.destination} on the radar`} onClick={() => onRowSelect(row.id)}>{cells(row)}</button>
              : <div className={rowClass(row)}>{cells(row)}</div>}</li>)}</ol>}
        </div>
      </div>
      <p className="readout flex justify-between gap-3 border-t border-[color:var(--fids-board-edge)] bg-[oklch(0.16_0.006_155)] px-5 py-2.5 text-[10px] uppercase text-muted-foreground"><span>{footerLabel ?? footer[view]} · UTC</span><span className="hidden sm:inline">{onRowSelect ? "Click a flight to track it · " : ""}Esc to close</span></p>
      </>}
    </DialogContent>
  </Dialog>;
}
