// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({ Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
vi.mock("@tanstack/react-start", async (load) => ({ ...(await load<object>()), useServerFn: (fn: unknown) => fn }));

import { OwnerPrivateHangar } from "./PrivateHangar";
import type { PilotOps } from "@/lib/pilot.functions";
import type { PrivateHangarStatus } from "@/lib/private-hangar";

const ops = { personal_types: [{ id: "C172", model: "Cessna 172", tier: 1, pax: 3, range_nm: 600, purchase_price: 50000 }] } as unknown as PilotOps;
const show = (h: Partial<PrivateHangarStatus>) => render(<QueryClientProvider client={new QueryClient()}><OwnerPrivateHangar ops={ops}
  hangar={{ enabled: true, owner: true, wallet: 0, company_cash: 80000, company_can_fund: true, aircraft: null, ...h }} /></QueryClientProvider>);
afterEach(cleanup);

describe("CR-99 OwnerPrivateHangar", () => {
  it("shows the split before the company pays for the first aircraft", () => {
    show({ wallet: 10000 });
    fireEvent.change(screen.getByLabelText("Private aircraft type"), { target: { value: "C172" } });
    fireEvent.click(screen.getByRole("button"));
    expect(screen.getByText("From company cash").nextSibling?.textContent).toMatch(/40,000/);
    expect(screen.getByText("Company cash after").nextSibling?.textContent).toMatch(/40,000/);
  });
  it("refuses the next aircraft when the private account is short", () => {
    show({ company_can_fund: false });
    fireEvent.change(screen.getByLabelText("Private aircraft type"), { target: { value: "C172" } });
    expect((screen.getByRole("button") as HTMLButtonElement).disabled).toBe(true);
  });
  it("shows the broker's offer and the balance after the sale", () => {
    show({ wallet: 1000, aircraft: { id: "a", registration: "SP-ABC", model: "Cessna 172", tier: 1, location_icao: "EPWA", airframe_hours: 3, status: "AVAILABLE", payout: 45000, overdue_deduction: 0, blocked: null } });
    fireEvent.click(screen.getByText("Sell to the broker"));
    expect(screen.getByText("Private account after the sale").nextSibling?.textContent).toMatch(/46,000/);
  });
});
