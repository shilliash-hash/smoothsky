import type { EconomyPlayer } from "./admin-economy.functions";

/** CR-145: presentation helpers for Admin -> Player earnings. */
export const KIND_LABEL: Record<string, string> = {
  PAX: "Passengers", CARGO: "All cargo", RELAY: "Co-op relay", WAREHOUSE: "Warehouse goods", CHARTER: "Charter", MEDEVAC: "MEDEVAC", AOG: "AOG delivery",
};
export const kindLabel = (kind: string) =>
  KIND_LABEL[kind] ?? kind.split("_").map(w => w.charAt(0) + w.slice(1).toLowerCase()).join(" ");

/** Profit per flight hour; null under 0.1 h, where the number means nothing. */
export const perHour = (net: number, hours: number): number | null => (hours >= 0.1 ? net / hours : null);
export const share = (part: number, whole: number): number | null => (whole > 0 ? Math.round((part / whole) * 100) : null);

export type PlayerOrder = "result" | "net" | "perHour" | "flights" | "balance";
export function sortPlayers(rows: EconomyPlayer[], order: PlayerOrder, desc: boolean): EconomyPlayer[] {
  const value = (p: EconomyPlayer) => order === "perHour" ? perHour(p.net, p.hours) : order === "flights" ? p.flights + p.for_others : p[order];
  return [...rows].sort((a, b) => {
    const x = value(a), y = value(b);
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1; // players without a value stay last
    return (desc ? y - x : x - y) || a.user_id.localeCompare(b.user_id);
  });
}
