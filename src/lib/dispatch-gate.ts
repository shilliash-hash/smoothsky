export const DISPATCH_ACTIVE_STATUSES = ["DISPATCHED", "EN_ROUTE", "DIVERTED"] as const;

export function isDispatchActive(status: string): boolean {
  return DISPATCH_ACTIVE_STATUSES.some(active => active === status);
}

/** The pilot gate runs before any fleet, airport or route planning reads. */
export async function loadDispatchWithoutActiveFlight<T>(
  readActiveFlight: () => Promise<T | null>,
  loadPlanning: () => Promise<unknown>,
): Promise<T | null> {
  const flight = await readActiveFlight();
  if (flight === null) await loadPlanning();
  return flight;
}

export const dispatchGateRefreshPolicy = {
  staleTime: Infinity,
  refetchInterval: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
  refetchOnMount: false,
} as const;