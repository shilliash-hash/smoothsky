import { describe, expect, it } from "vitest";
import { accountLabel, cleanLedgerDescription, entryTypeLabel, titleCaseCode } from "./ledger-format";

describe("CR-34 ledger labels", () => {
  it("maps known entry types", () => { expect(entryTypeLabel("RENTAL_DAMAGE")).toBe("Rental landing penalty"); expect(entryTypeLabel("DIVIDEND")).toBe("Dividend payout"); });
  it("maps accounts", () => { expect(accountLabel("COMPANY_CASH")).toBe("Company Cash"); expect(accountLabel("AIRCRAFT_ASSETS")).toBe("Aircraft Assets"); });
  it("falls back to Title Case without underscores", () => { expect(titleCaseCode("MY_NEW_CODE")).toBe("My New Code"); expect(accountLabel("SOME_NEW_ACCOUNT")).toBe("Some New Account"); });
  it("cleans raw description prefix", () => { expect(cleanLedgerDescription("TICKET_REVENUE – SK101 · ENVA→EKCH")).toBe("Ticket revenue – SK101 · ENVA→EKCH"); });
  it("leaves normal descriptions alone", () => { expect(cleanLedgerDescription("Lease payment – LN-EEK")).toBe("Lease payment – LN-EEK"); });
});
