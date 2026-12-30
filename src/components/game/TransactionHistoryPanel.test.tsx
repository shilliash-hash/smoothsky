import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TransactionHistoryPanel } from "./TransactionHistoryPanel";

const mocks = vi.hoisted(() => ({ debrief: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({ Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
vi.mock("@/lib/flight-details", () => ({ flightDebriefQuery: (id: string) => ({ queryKey: ["flight-debrief", id], queryFn: () => mocks.debrief(id) }) }));
vi.mock("@/lib/reputation", () => ({ eventKindLabel: {}, eventNoteLabel: {}, flightReputationEventQuery: (id: string) => ({ queryKey: ["rep", id], queryFn: async () => null }) }));
vi.mock("@/lib/weather-ops", () => ({ flightWeatherOpsQuery: (id: string) => ({ queryKey: ["wx", id], queryFn: async () => null }) }));
vi.mock("./WeatherOpsPanel", () => ({ WeatherOpsPanel: () => null }));
vi.mock("./ShareFlightCard", () => ({ ShareFlightCard: () => null }));
vi.mock("./ScheduledRoutesCard", () => ({ RouteDebriefLine: () => null }));
vi.mock("./ConnectingPassengers", () => ({ ConnectionsDebrief: () => null }));
vi.mock("@/lib/game", () => {
  const row = (id: number, entry_type: string, flight_id: string | null, company_delta: number) => ({
    id, entry_type, flight_id, company_delta, balance_after: 1000, created_at: "2026-12-29T10:55:00Z", description: entry_type === "FUEL_EXPENSE" ? "Fuel uplift – 812.4 gal · LN-ODA · ENVA" : "Weekly lease payment", reference: null,
    debit_account: "", credit_account: "", aircraft_id: "x", registration: "LN-ODA", flight_number: flight_id && "FJO1001", origin_icao: flight_id && "ENVA", destination_icao: flight_id && "BIAR",
  });
  return {
    TRANSACTION_PREVIEW_SIZE: 8, TRANSACTION_MODAL_PAGE_SIZE: 25,
    ledgerAircraftQuery: () => ({ queryKey: ["aircraft"], queryFn: async () => [] }),
    transactionPageQuery: () => ({ queryKey: ["tx"], queryFn: async () => ({ next: null, rows: [row(4, "HUB_DEV_BONUS", "f1", 69), row(3, "TICKET_REVENUE", "f1", 6902), row(2, "FUEL_EXPENSE", "f1", -325), row(1, "LEASE_PAYMENT", null, -2622)] }) }),
  };
});

afterEach(() => { cleanup(); vi.clearAllMocks(); });

it("reads the debrief of a settled flight only after Details is pressed", async () => {
  mocks.debrief.mockResolvedValue({ id: "f1", aircraft_id: "x", settlement: { net: 6276, ticket_revenue: 6902 }, estimate: null, telemetry: null, estimated_minutes: 90, divert_state: null });
  render(<QueryClientProvider client={new QueryClient()}><TransactionHistoryPanel companyId="c" /></QueryClientProvider>);
  const button = await screen.findByRole("button", { name: "Flight debrief FJO1001" });
  expect(button.closest("tr")).toHaveTextContent("Hub bonus");
  expect(mocks.debrief).not.toHaveBeenCalled();
  fireEvent.click(button);
  await waitFor(() => expect(screen.getByRole("dialog")).toHaveTextContent("Cash credited at landing"));
  expect(mocks.debrief).toHaveBeenCalledExactlyOnceWith("f1");
});

it("names the fuel paid at dispatch and shows purchase and burn in the debrief", async () => {
  mocks.debrief.mockResolvedValue({ id: "f1", aircraft_id: "x", settlement: { net: 7215.66, ticket_revenue: 9385.2, fuel_cost: 5679.46 }, estimate: { fuel_uplift_gal: 812.4, fuel_uplift_cost: 3890.12, fuel_cost: 3322.31 }, telemetry: null, estimated_minutes: 90, divert_state: null });
  render(<QueryClientProvider client={new QueryClient()}><TransactionHistoryPanel companyId="c" /></QueryClientProvider>);
  expect(await screen.findByText("Fuel (paid at dispatch)")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Flight debrief FJO1001" }));
  const dialog = screen.getByRole("dialog");
  await waitFor(() => expect(dialog).toHaveTextContent("Bought before departure: 812.4 gal-3,890.12 SC"));
  expect(dialog).toHaveTextContent("Fuel (burned from tank)-5,679.46 SC");
  expect(dialog).toHaveTextContent("+12,895.12 SC");
});
