import { describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { dispatchGateRefreshPolicy, isDispatchActive, loadDispatchWithoutActiveFlight } from "./dispatch-gate";

describe("Dispatch active pilot gate", () => {
  it.each(["DISPATCHED", "EN_ROUTE", "DIVERTED"])("does not load other aircraft or routes with a %s flight", async status => {
    const flight = { id: "my-flight", status };
    const planning = vi.fn(async () => undefined);
    expect(isDispatchActive(status)).toBe(true);
    expect(await loadDispatchWithoutActiveFlight(async () => flight, planning)).toEqual(flight);
    expect(planning).not.toHaveBeenCalled();
  });

  it("loads planning only after a fresh read confirms no active flight", async () => {
    const calls: string[] = [];
    await loadDispatchWithoutActiveFlight(async () => { calls.push("pilot-check"); return null; }, async () => { calls.push("planning"); });
    expect(calls).toEqual(["pilot-check", "planning"]);
    expect(isDispatchActive("COMPLETED")).toBe(false);
    expect(isDispatchActive("CANCELLED")).toBe(false);
  });

  it("fails closed when the pilot flight read fails", async () => {
    const planning = vi.fn(async () => undefined);
    await expect(loadDispatchWithoutActiveFlight(async () => { throw new Error("Offline"); }, planning)).rejects.toThrow("Offline");
    expect(planning).not.toHaveBeenCalled();
  });

  it("keeps the gate cached without automatic interval, focus, reconnect or mount refreshes", async () => {
    const client = new QueryClient();
    const read = vi.fn(async () => ({ id: "my-flight", status: "DISPATCHED" }));
    const options = { queryKey: ["dispatch-active-flight", "pilot"], queryFn: read, ...dispatchGateRefreshPolicy };
    await client.fetchQuery(options);
    await client.ensureQueryData(options);
    expect(read).toHaveBeenCalledTimes(1);
    expect(options.refetchInterval).toBe(false);
    expect(options.refetchOnWindowFocus).toBe(false);
    expect(options.refetchOnReconnect).toBe(false);
    expect(options.refetchOnMount).toBe(false);
    client.clear();
  });

  it("rechecks on re-entry instead of trusting a cached completed or cancelled flight", async () => {
    const client = new QueryClient();
    const read = vi.fn().mockResolvedValueOnce({ id: "my-flight", status: "DISPATCHED" }).mockResolvedValueOnce(null);
    const options = { queryKey: ["dispatch-active-flight", "pilot"], queryFn: read, ...dispatchGateRefreshPolicy };
    await client.fetchQuery(options);
    const planning = vi.fn(async () => undefined);
    await loadDispatchWithoutActiveFlight(() => client.fetchQuery({ ...options, staleTime: 0 }), planning);
    expect(read).toHaveBeenCalledTimes(2);
    expect(planning).toHaveBeenCalledTimes(1);
    client.clear();
  });
});