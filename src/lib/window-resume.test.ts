import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authCacheAction, shouldRefetchOnResume } from "./window-resume";

const MIN = 60_000;

describe("window resume", () => {
  let client: QueryClient;
  let stops: (() => void)[];
  beforeEach(() => { vi.useFakeTimers(); client = new QueryClient(); stops = []; });
  afterEach(() => { stops.forEach(stop => stop()); client.clear(); vi.useRealTimers(); });

  async function mount(queryKey: unknown[], staleTime: number) {
    const queryFn = vi.fn(async () => 1);
    stops.push(new QueryObserver(client, { queryKey, queryFn, staleTime }).subscribe(() => undefined));
    await vi.advanceTimersByTimeAsync(0);
    return queryFn;
  }
  async function resume() {
    const now = Date.now();
    const boardActive = client.getQueryCache().findAll({ queryKey: ["operational-board"], type: "active" }).length > 0;
    await client.refetchQueries({ type: "active", predicate: q => shouldRefetchOnResume(q, now, boardActive) }, { cancelRefetch: false });
  }

  it("keeps each query's own staleTime", async () => {
    const economy = await mount(["economy"], 15 * MIN);
    const pledges = await mount(["route-pledges-public"], 10 * MIN);
    await vi.advanceTimersByTimeAsync(5 * MIN);
    await resume();
    expect(economy).toHaveBeenCalledTimes(1);
    expect(pledges).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(6 * MIN);
    await resume();
    expect(economy).toHaveBeenCalledTimes(1);
    expect(pledges).toHaveBeenCalledTimes(2);
  });

  it("re-reads shared offers another player may have taken", async () => {
    const missions = await mount(["missions"], 10 * MIN);
    await vi.advanceTimersByTimeAsync(20_000);
    await resume();
    expect(missions).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10_000);
    await resume();
    expect(missions).toHaveBeenCalledTimes(2);
  });

  it("limits staleTime 0 queries to one read per 30 s", async () => {
    const pilot = await mount(["pilot-profile"], 0);
    await vi.advanceTimersByTimeAsync(20_000);
    await resume();
    expect(pilot).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10_000);
    await resume();
    expect(pilot).toHaveBeenCalledTimes(2);
  });

  it("still re-checks the active flight gate, which never goes stale on its own", async () => {
    const gate = await mount(["dispatch-active-flight", "u"], Infinity);
    await vi.advanceTimersByTimeAsync(11_000);
    await resume();
    expect(gate).toHaveBeenCalledTimes(2);
  });

  it("shows a landed flight on pages without the board after 2 min", async () => {
    const logbook = await mount(["flight-logbook", "c", "summary"], 10 * MIN);
    await vi.advanceTimersByTimeAsync(MIN);
    await resume();
    expect(logbook).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(MIN);
    await resume();
    expect(logbook).toHaveBeenCalledTimes(2);
  });

  it("leaves landing data to the board sync on the Dashboard", async () => {
    const board = await mount(["operational-board", "c"], 20_000);
    const bases = await mount(["bases"], 5 * MIN);
    await vi.advanceTimersByTimeAsync(3 * MIN);
    await resume();
    expect(board).toHaveBeenCalledTimes(2);
    expect(bases).toHaveBeenCalledTimes(1);
  });

  it("retries a query that failed while the tab was away", async () => {
    let fail = true;
    const queryFn = vi.fn(async () => { if (fail) throw new Error("expired"); return 1; });
    stops.push(new QueryObserver(client, { queryKey: ["economy"], queryFn, staleTime: 15 * MIN, retry: false }).subscribe(() => undefined));
    await vi.advanceTimersByTimeAsync(0);
    fail = false;
    await resume();
    expect(client.getQueryData(["economy"])).toBe(1);
  });
});

describe("auth events", () => {
  it("ignores the SIGNED_IN repeated on every tab return", () => {
    expect(authCacheAction("SIGNED_IN", "a", "a")).toBe("none");
    expect(authCacheAction("INITIAL_SESSION", undefined, "a")).toBe("none");
    expect(authCacheAction("TOKEN_REFRESHED", "a", "a")).toBe("none");
  });
  it("refreshes on a real sign-in, another account or edited user data", () => {
    expect(authCacheAction("SIGNED_IN", null, "a")).toBe("invalidate");
    expect(authCacheAction("SIGNED_IN", undefined, "a")).toBe("invalidate");
    expect(authCacheAction("SIGNED_IN", "a", "b")).toBe("invalidate");
    expect(authCacheAction("USER_UPDATED", "a", "a")).toBe("invalidate");
    expect(authCacheAction("SIGNED_OUT", "a", null)).toBe("clear");
  });
});
