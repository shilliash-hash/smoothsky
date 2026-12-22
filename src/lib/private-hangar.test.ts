import { describe, expect, it } from "vitest";
import { forfeitNotice, purchasePlan, type PrivateHangarStatus } from "./private-hangar";

const base: PrivateHangarStatus = { enabled: true, owner: true, wallet: 0, company_cash: 100_000, company_can_fund: true, aircraft: null };
const money = (v: number) => `${v} SC`;

describe("CR-99 private hangar", () => {
  it("lets the company pay only the missing part of the first aircraft", () => {
    expect(purchasePlan(50_000, base)).toEqual({ fromCompany: 50_000, fromWallet: 0, block: null });
    expect(purchasePlan(50_000, { ...base, wallet: 20_000.5 })).toEqual({ fromCompany: 29_999.5, fromWallet: 20_000.5, block: null });
    expect(purchasePlan(50_000, { ...base, company_cash: 10 }).block).toMatch(/company cash/);
  });
  it("uses only the private account for the next aircraft", () => {
    expect(purchasePlan(50_000, { ...base, company_can_fund: false }).block).toMatch(/private account/);
    expect(purchasePlan(50_000, { ...base, company_can_fund: false, wallet: 60_000 })).toEqual({ fromCompany: 0, fromWallet: 50_000, block: null });
  });
  it("names the exact loss before restructuring, and stays silent when there is none", () => {
    const aircraft = { id: "a", registration: "SP-ABC", model: "Cessna 172", tier: 1, location_icao: "EPWA", airframe_hours: 1, status: "AVAILABLE", payout: 1, overdue_deduction: 0, blocked: null };
    expect(forfeitNotice({ ...base, wallet: 500, aircraft }, money)).toBe("You will also lose your private aircraft SP-ABC (Cessna 172) and 500 SC on your private account.");
    expect(forfeitNotice(base, money)).toBeNull();
    expect(forfeitNotice({ ...base, wallet: 500, enabled: false }, money)).toBeNull();
    expect(forfeitNotice(null, money)).toBeNull();
  });
});
