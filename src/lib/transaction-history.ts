export type FlightTransaction = {
  registration: string | null;
  flight_id: string | null;
  flight_number: string | null;
  origin_icao: string | null;
  destination_icao: string | null;
  description: string;
};

export function flightTransactionContext(entry: FlightTransaction): string | null {
  if (!entry.flight_id || !entry.flight_number || !entry.registration || !entry.origin_icao || !entry.destination_icao) return null;
  return `${entry.flight_number} · ${entry.registration} · ${entry.origin_icao} → ${entry.destination_icao}`;
}

/**
 * CR-129: entry types posted only once a flight is settled. Fuel, airport fees and rental damage are left out: they are
 * also posted at refuelling or at a divert alternate, when there is no debrief to open yet.
 */
const SETTLED_FLIGHT_ENTRIES = new Set([
  "TICKET_REVENUE", "PASSENGER_TIP", "HANDLING_FEES", "MAINTENANCE_RESERVE", "LEASE_INSURANCE", "HUB_DEV_BONUS",
  "PILOT_COMMISSION", "PERSONAL_PAYOUT", "FLIGHT_CLAWBACK",
]);

export type TransactionRowLayout = {
  /** First row of a block (a flight, or company entries between flights): drawn under the strong separator. */
  startsBlock: boolean;
  /** Newest row of a settled flight's block: carries the Details button. */
  showDetails: boolean;
};

/** Layout of newest-first ledger rows. Neighbouring entries of one flight form a block; uses only the loaded page. */
export function transactionRowLayout(rows: { flight_id: string | null; entry_type: string }[]): TransactionRowLayout[] {
  const layout: TransactionRowLayout[] = [];
  let first = 0;
  rows.forEach((row, i) => {
    const sameBlock = i > 0 && rows[i - 1]!.flight_id === row.flight_id;
    if (!sameBlock) first = i;
    layout.push({ startsBlock: i > 0 && !sameBlock, showDetails: false });
    if (row.flight_id && SETTLED_FLIGHT_ENTRIES.has(row.entry_type)) layout[first]!.showDetails = true;
  });
  return layout;
}
