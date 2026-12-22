// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({ Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
vi.mock("@tanstack/react-start", async (load) => ({ ...(await load<object>()), useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/airport-directory", () => ({ useAirportDirectorySearch: () => ({ data: [] }) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: async () => ({ data: true }) } }));

import { FreelancerCard } from "./FreelancerCard";
import type { FreelancerStatus } from "@/lib/freelancer";

const status = (over: object = {}) => ({
  enabled: true, can_start: false, start_capital: 1500, airline_capital: 30000, max_tier: 3, max_lease_weeks: 4, freeze_min_days: 3, converted_at: null,
  active: true, company_id: "c", home_icao: "EPWA", last_icao: null, cash: 5000, wallet: 0, earned: 4000, flights: 4, need_earned: 10000, need_flights: 10,
  ready: false, blocker: null, full: { company: 32500, wallet: 2500 }, early: { company: 30000, wallet: 3500 },
  restart: { available: false, max_cash: 200, next_at: null }, next_freeze_at: null, ...over,
}) as FreelancerStatus;
function show(s: FreelancerStatus | null) {
  const qc = new QueryClient(); qc.setQueryData(["freelancer"], s);
  return render(<QueryClientProvider client={qc}><FreelancerCard /></QueryClientProvider>);
}
afterEach(cleanup);

describe("CR-97 FreelancerCard", () => {
  it("shows nothing without an active freelancer business", () => { expect(show(null).container.innerHTML).toBe(""); });
  it("warns about the smaller terms before the goal and needs consent", () => {
    show(status());
    fireEvent.click(screen.getByText("Start an airline early"));
    expect(screen.getByText(/You have not reached the goal yet/)).toBeTruthy();
    expect(screen.getByText(/3,500/)).toBeTruthy();
    expect((screen.getByText("Start airline") as HTMLButtonElement).disabled).toBe(true);
  });
  it("blocks the conversion while a flight is active and offers the fresh start only when allowed", () => {
    show(status({ ready: true, blocker: "ACTIVE_FLIGHT", restart: { available: true, max_cash: 200, next_at: null } }));
    expect((screen.getByText("Start your airline") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Fresh start")).toBeTruthy();
  });
});
