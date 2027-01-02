/** CR-149: pure helpers for the Dashboard UTC clock. All input is epoch milliseconds from the player's device. */
const pad = (n: number) => String(n).padStart(2, "0");

export function utcTime(ms: number) {
  const d = new Date(ms);
  return { hhmm: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`, ss: pad(d.getUTCSeconds()) };
}

export function utcDate(ms: number) {
  return new Date(ms)
    .toLocaleDateString("en-GB", {
      weekday: "short",
      day: "2-digit",
      month: "short",
      timeZone: "UTC",
    })
    .replace(",", "");
}

/** Hand angles in degrees, clockwise from 12 o'clock. */
export function utcHands(ms: number) {
  const d = new Date(ms);
  const s = d.getUTCSeconds();
  const m = d.getUTCMinutes() + s / 60;
  const h = (d.getUTCHours() % 12) + m / 60;
  return { hour: h * 30, minute: m * 6, second: s * 6 };
}

/** offsetMinutes as returned by Date#getTimezoneOffset (UTC minus local). */
export function utcOffsetLabel(offsetMinutes: number) {
  const east = -offsetMinutes;
  if (east === 0) return "UTC";
  const abs = Math.abs(east);
  return `UTC${east > 0 ? "+" : "−"}${Math.floor(abs / 60)}${abs % 60 ? `:${pad(abs % 60)}` : ""}`;
}

/** The player's own time, or null when it equals UTC (nothing to convert). */
export function localTime(ms: number, offsetMinutes = new Date(ms).getTimezoneOffset()) {
  if (offsetMinutes === 0) return null;
  return { hhmm: utcTime(ms - offsetMinutes * 60_000).hhmm, offset: utcOffsetLabel(offsetMinutes) };
}
