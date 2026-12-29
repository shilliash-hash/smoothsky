import { describe, expect, it } from "vitest";
import { flightTransactionContext, transactionRowLayout } from "./transaction-history";

describe("flight transaction identity", () => {
  const flight = { flight_number: "FJO101", registration: "SP-SHI", flight_id: "b3c94522-ccdd-4000-8000-000000000001", origin_icao: "EPGD", destination_icao: "EPBY", description: "Legacy description" };
  it("identifies a flight by number, registration and route instead of a technical hash", () => {
    expect(flightTransactionContext(flight)).toBe("FJO101 · SP-SHI · EPGD → EPBY");
  });
  it("does not fabricate a flight identity for non-flight entries", () => {
    expect(flightTransactionContext({ ...flight, flight_id: null })).toBeNull();
  });
});

describe("transaction blocks", () => {
  const row = (flight_id: string | null, entry_type: string) => ({ flight_id, entry_type });
  it("puts one Details button on the newest entry of a settled flight and separates blocks", () => {
    const layout = transactionRowLayout([
      row("a", "HUB_DEV_BONUS"), row("a", "AIRPORT_FEES"), row("a", "TICKET_REVENUE"), row("a", "FUEL_EXPENSE"),
      row(null, "LEASE_PAYMENT"), row(null, "FOB_UPKEEP"), row("b", "AIRPORT_FEES"), row("b", "TICKET_REVENUE"), row("c", "TICKET_REVENUE"),
    ]);
    expect(layout.map(l => l.showDetails)).toEqual([true, false, false, false, false, false, true, false, true]);
    expect(layout.map(l => l.startsBlock)).toEqual([false, false, false, false, true, false, true, false, true]);
  });
  it("offers no Details before settlement: refuelled, diverted or cancelled flights", () => {
    const layout = transactionRowLayout([row("a", "FUEL_EXPENSE"), row("b", "AIRPORT_FEES"), row("b", "RENTAL_DAMAGE"), row("c", "FUEL_REFUND"), row("c", "FUEL_EXPENSE")]);
    expect(layout.some(l => l.showDetails)).toBe(false);
  });
});
