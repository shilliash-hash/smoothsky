// @vitest-environment jsdom
// CR-146: Global falls back to the latest landings of all airlines when nobody is flying, with one read and no polling.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];
let live: object[] = [];
const landed = Array.from({ length: 20 }, (_, i) => ({ id: `r${i}`, flight_number: `CRW${i}`, origin_icao: "EPGD", destination_icao: "EPWA", completed_at: new Date(Date.now() - (i + 1) * 3_600_000).toISOString(), distance_nm: 160, airline_name: `Airline ${i}`, aircraft_model: "Cessna 172", registration: "SP-CRW", is_own: false }));
const flying = { id: "l1", flight_number: "LIVE1", origin_icao: "EPGD", destination_icao: "EPWA", status: "EN_ROUTE", departed_at: null, eta_at: null, airline_name: "Sky Now", aircraft_model: "Cessna 172", registration: "SP-NOW", is_own: false };

vi.mock("@tanstack/react-router", () => ({ Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
vi.mock("./FlightBriefing", () => ({ FlightBriefing: () => null }));
vi.mock("./RecallFlightButton", () => ({ RecallFlightButton: () => null }));
vi.mock("./WorldConnectionsBoard", () => ({ WorldConnectionsBoard: () => null }));
vi.mock("@/integrations/supabase/client", () => {
  const result = (name: string) => ({ data: name === "world_recent_flights" ? landed : name === "get_live_radar_flights" ? live : name === "my_connections" ? null : [], error: null });
  const chain = (name: string): unknown => new Proxy({}, { get: (_, key) => (key === "then" ? (ok: (v: unknown) => void) => ok(result(name)) : () => chain(name)) });
  return { supabase: { rpc: (name: string) => { calls.push(name); return chain(name); }, from: (name: string) => chain(name) } };
});

import { OperationalFlightsBoard } from "./OperationalFlightsBoard";

const count = (name: string) => calls.filter((c) => c === name).length;
const show = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><OperationalFlightsBoard companyId="c" /></QueryClientProvider>);
const tab = (name: RegExp) => within(screen.getByRole("group", { name: "Flight board view" })).getByRole("button", { name });
beforeEach(() => { calls.length = 0; live = []; });
afterEach(cleanup);

describe("CR-146 Recent global", () => {
  it("does not ask before Global is opened, then shows two landings", async () => {
    show();
    expect(count("world_recent_flights")).toBe(0);
    fireEvent.click(tab(/^Global/));
    await screen.findByText("Airline 0");
    expect(screen.getByText("Airline 1")).toBeTruthy();
    expect(screen.queryByText("Airline 2")).toBeNull();
    expect(screen.getByText("1 h ago")).toBeTruthy();
    expect(screen.getByText(/18 more/)).toBeTruthy();
  });
  it("expands to 20 rows without a second read", async () => {
    show();
    fireEvent.click(tab(/^Global/));
    await screen.findByText("Airline 0");
    fireEvent.click(screen.getByText(/Expand for full view/));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getAllByRole("listitem")).toHaveLength(20);
    expect(within(dialog).getByRole("button", { name: "Recent global" }).getAttribute("aria-pressed")).toBe("true");
    expect(count("world_recent_flights")).toBe(1);
  });
  it("shows live flights first and keeps the recent list one click away", async () => {
    live = [flying];
    show();
    fireEvent.click(tab(/^Global/));
    await screen.findByText("Sky Now");
    expect(count("world_recent_flights")).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "Recent global" }));
    await screen.findByText("Airline 0");
    fireEvent.click(screen.getByRole("button", { name: /^Live/ }));
    await screen.findByText("Sky Now");
  });
  it("lets the player look at an empty live list", async () => {
    show();
    fireEvent.click(tab(/^Global/));
    await screen.findByText("Airline 0");
    fireEvent.click(screen.getByRole("button", { name: /^Live/ }));
    await waitFor(() => expect(screen.getByText("No active flights across the network")).toBeTruthy());
  });
});
