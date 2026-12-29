import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { accountLabel, cleanLedgerDescription, entryTypeLabel } from "@/lib/ledger-format";
import { displayTerminology } from "@/lib/display-terminology";
import { flightTransactionContext, transactionRowLayout } from "@/lib/transaction-history";
import { formatCr } from "@/lib/rules";
import { FlightDebrief } from "./FlightDebrief";
import {
  ledgerAircraftQuery,
  transactionPageQuery,
  TRANSACTION_MODAL_PAGE_SIZE,
  TRANSACTION_PREVIEW_SIZE,
  type TransactionHistoryRow,
} from "@/lib/game";

// Dashboard transaction history: a short preview (TRANSACTION_PREVIEW_SIZE rows, one small keyset read) and a modal
// that walks the ledger page by page with a cursor stack. The modal reads nothing until it is opened.
// CR-129: entries of one flight form a block; "Details" opens the Flight Debrief, which is read only on click.

const pad = (n: number) => String(n).padStart(2, "0");
/** Compact one-line stamp for the table (local time, 24 h); the full timestamp is in the cell's tooltip. */
function compactStamp(iso: string) {
  const d = new Date(iso);
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function Rows({ rows, pending, error, accounts }: { rows: TransactionHistoryRow[]; pending: boolean; error: unknown; accounts: boolean }) {
  const cols = accounts ? 6 : 5;
  const layout = transactionRowLayout(rows);
  return (
    <tbody className="readout">
      {(pending || error || rows.length === 0) && (
        <tr><td colSpan={cols} className="p-6 text-center text-muted-foreground">{pending ? "Loading transactions…" : error ? "Unable to load transactions." : "No transactions yet."}</td></tr>
      )}
      {!pending && !error && rows.map((e, i) => {
        const { startsBlock, showDetails } = layout[i]!;
        const flight = flightTransactionContext(e);
        const text = displayTerminology(cleanLedgerDescription(e.description));
        return (
          <tr key={e.id} className={i === 0 ? "" : startsBlock ? "border-t-2 border-primary/40" : "border-t border-border/40"}>
            <td className="whitespace-nowrap px-3 py-2 text-xs text-muted-foreground" title={new Date(e.created_at).toLocaleString("en-US")}>{compactStamp(e.created_at)}</td>
            <td className="whitespace-nowrap px-3 py-2">{entryTypeLabel(e.entry_type)}</td>
            <td className={`px-3 py-2 font-sans ${accounts ? "" : "w-full max-w-0"}`} title={accounts ? undefined : text}>
              <div className="flex items-center justify-between gap-3">
                <span className={`min-w-0 ${accounts ? "" : "truncate"} ${flight ? "readout text-primary" : ""}`}>{flight ?? text}</span>
                {showDetails && e.flight_id && <FlightDebrief flightId={e.flight_id} flightNumber={e.flight_number} route={`${e.origin_icao} → ${e.destination_icao}`} settlement={null} label="Details" className="-my-1 h-6 shrink-0 px-2 [&_svg]:hidden 2xl:[&_svg]:block" />}
              </div>
            </td>
            {accounts && <td className="px-3 py-2 text-xs text-muted-foreground">{accountLabel(e.debit_account)} / {accountLabel(e.credit_account)}</td>}
            <td className={`whitespace-nowrap px-3 py-2 text-right ${e.company_delta >= 0 ? "text-success" : "text-destructive"}`}>{e.company_delta >= 0 ? "+" : ""}{formatCr(e.company_delta)}</td>
            <td className="whitespace-nowrap px-3 py-2 text-right">{formatCr(e.balance_after)}</td>
          </tr>
        );
      })}
    </tbody>
  );
}

function Head({ accounts }: { accounts: boolean }) {
  return (
    <thead className="bg-panel text-left text-xs uppercase text-muted-foreground">
      <tr className="border-b border-border">
        <th className="px-3 py-2.5">Date</th><th className="px-3 py-2.5">Type</th><th className="px-3 py-2.5">Description</th>
        {accounts && <th className="px-3 py-2.5">Accounts (Dr / Cr)</th>}
        <th className="px-3 py-2.5 text-right">Amount</th><th className="px-3 py-2.5 text-right">Balance</th>
      </tr>
    </thead>
  );
}

function HistoryModal({ companyId, aircraftId, open, onOpenChange }: { companyId: string; aircraftId: string | null; open: boolean; onOpenChange: (open: boolean) => void }) {
  // cursors[i] = p_before_id of page i (null = newest). Prev pops, Next pushes the last id of the current page.
  const [cursors, setCursors] = useState<(number | null)[]>([null]);
  const cursor = cursors[cursors.length - 1] ?? null;
  const page = useQuery({ ...transactionPageQuery(companyId, aircraftId, cursor, TRANSACTION_MODAL_PAGE_SIZE), enabled: open, placeholderData: keepPreviousData });
  const rows = page.data?.rows ?? [];
  return (
    <Dialog open={open} onOpenChange={(o) => { onOpenChange(o); if (!o) setCursors([null]); }}>
      <DialogContent className="flex max-h-[88vh] w-[min(1100px,calc(100vw-2rem))] max-w-none flex-col gap-3">
        <DialogTitle>Transaction history</DialogTitle>
        <DialogDescription>{aircraftId ? "Entries for the selected aircraft" : "All aircraft & company entries"} · newest first · {TRANSACTION_MODAL_PAGE_SIZE} per page</DialogDescription>
        <div className="min-h-0 flex-1 overflow-auto border-y border-border">
          <table className="w-full min-w-[820px] text-sm">
            <Head accounts />
            <Rows rows={rows} pending={page.isPending} error={page.error} accounts />
          </table>
        </div>
        <div className="flex items-center justify-between gap-3">
          <span className="readout text-xs text-muted-foreground">Page {cursors.length}{page.isFetching ? " · loading…" : ""}</span>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" disabled={cursors.length === 1 || page.isFetching} onClick={() => setCursors((c) => c.slice(0, -1))}><ChevronLeft className="h-4 w-4" />Newer</Button>
            <Button variant="outline" size="sm" disabled={page.data?.next == null || page.isFetching} onClick={() => { const n = page.data?.next ?? null; if (n !== null) setCursors((c) => [...c, n]); }}>Older<ChevronRight className="h-4 w-4" /></Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function TransactionHistoryPanel({ companyId }: { companyId: string }) {
  const [aircraftId, setAircraftId] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const { data: historyAircraft = [] } = useQuery(ledgerAircraftQuery(companyId));
  const preview = useQuery({ ...transactionPageQuery(companyId, aircraftId, null, TRANSACTION_PREVIEW_SIZE), placeholderData: keepPreviousData });
  const rows = preview.data?.rows ?? [];
  return (
    <section className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">Transaction history</h2>
        <Select value={aircraftId ?? "all"} onValueChange={(value) => setAircraftId(value === "all" ? null : value)}>
          <SelectTrigger aria-label="Filter transactions by aircraft" className="w-full sm:w-64"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All aircraft & company entries</SelectItem>
            {historyAircraft.map((aircraft) => <SelectItem key={aircraft.id} value={aircraft.id}>{aircraft.registration}{aircraft.returned_at ? " · Returned" : ""}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      <div className="mt-3 overflow-x-auto border-y border-border">
        <table className="w-full min-w-[720px] table-auto text-sm">
          <Head accounts={false} />
          <Rows rows={rows} pending={preview.isPending} error={preview.error} accounts={false} />
        </table>
      </div>
      {(preview.data?.next != null || rows.length > 0) && (
        <div className="mt-3 flex justify-center">
          <Button variant="outline" size="sm" onClick={() => setOpen(true)}>Show more</Button>
        </div>
      )}
      <HistoryModal key={aircraftId ?? "all"} companyId={companyId} aircraftId={aircraftId} open={open} onOpenChange={setOpen} />
    </section>
  );
}
