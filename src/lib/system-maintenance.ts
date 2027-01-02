/**
 * CR-147 (docs/sql/0232): maintenance notice. The server decides who may dispatch; this file only words the notice.
 * The notice travels with the existing site settings reply: no extra request, no polling.
 */
export type MaintenanceNotice = { starts_at: string; expected_end_at: string; locked: boolean; /** Optional note typed by the admin; plain text. */ message?: string | null };
export const MAINTENANCE_MESSAGE_MAX = 280;

/** "14:30 zulu (UTC)"; with the date when it is another UTC day. Same format as maintenance_zulu() in SQL. */
export function zulu(iso: string, now: number): string {
  const d = new Date(iso);
  const time = d.toISOString().slice(11, 16);
  const sameDay = d.toISOString().slice(0, 10) === new Date(now).toISOString().slice(0, 10);
  const day = sameDay ? "" : `${d.getUTCDate()} ${d.toLocaleString("en-US", { month: "short", timeZone: "UTC" })} `;
  return `${day}${time} zulu (UTC)`;
}

export type MaintenanceText = { phase: "planned" | "closed" | "running"; title: string; body: string };

export function maintenanceText(m: MaintenanceNotice, now: number): MaintenanceText {
  const running = Date.parse(m.starts_at) <= now;
  const end = zulu(m.expected_end_at, now);
  if (running || m.locked) {
    return {
      phase: running ? "running" : "closed",
      title: Date.parse(m.expected_end_at) > now ? `System maintenance - estimated time of completion ${end}` : "System maintenance - taking longer than planned",
      body: "New flights cannot be dispatched until then. Already flying? Finish as usual and keep ACARS running: if it loses the connection, you can still resume after the maintenance.",
    };
  }
  return {
    phase: "planned",
    title: `Planned system maintenance: ${zulu(m.starts_at, now)}, estimated time of completion ${end}`,
    body: "Until then you can dispatch any flight that lands before the start. Flights in progress are safe.",
  };
}

const KEY = "smoothsky.maintenance";
const MAX_OVERRUN_MS = 24 * 3_600_000;

export function parseNotice(value: unknown): MaintenanceNotice | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (typeof v["starts_at"] !== "string" || typeof v["expected_end_at"] !== "string") return null;
  if (!Number.isFinite(Date.parse(v["starts_at"])) || !Number.isFinite(Date.parse(v["expected_end_at"]))) return null;
  return { starts_at: v["starts_at"], expected_end_at: v["expected_end_at"], locked: v["locked"] === true, message: typeof v["message"] === "string" && v["message"].trim() ? v["message"].slice(0, MAINTENANCE_MESSAGE_MAX) : null };
}

/** Keeps the last known window in the browser, so it can be shown while the database is offline. `undefined` = not known, keep it. */
export function rememberNotice(notice: MaintenanceNotice | null | undefined): void {
  if (notice === undefined) return;
  try {
    if (notice) localStorage.setItem(KEY, JSON.stringify(notice));
    else localStorage.removeItem(KEY);
  } catch { /* private mode: the notice is only shown while the server answers */ }
}

/** Only for a server that does not answer: a remembered window that has started and is not long overdue. */
export function rememberedNotice(now: number): MaintenanceNotice | null {
  try {
    const m = parseNotice(JSON.parse(localStorage.getItem(KEY) ?? "null"));
    return m && Date.parse(m.starts_at) <= now && Date.parse(m.expected_end_at) + MAX_OVERRUN_MS > now ? m : null;
  } catch {
    return null;
  }
}

/** Refusal raised by the dispatch trigger (enforce_maintenance_window). */
export const isMaintenanceRefusal = (message: string): boolean => message.startsWith("System maintenance");

/** <input type="datetime-local"> read and written as UTC. */
export const toUtcInput = (iso: string): string => new Date(iso).toISOString().slice(0, 16);
export function fromUtcInput(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const t = Date.parse(`${value}:00Z`);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}
