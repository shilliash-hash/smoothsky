// @vitest-environment jsdom
// CR-147 — wording of the maintenance notice and what the browser remembers while the server is offline.
import { afterEach, describe, expect, it } from "vitest";
import { fromUtcInput, isMaintenanceRefusal, maintenanceText, parseNotice, rememberedNotice, rememberNotice, toUtcInput, zulu } from "./system-maintenance";

const at = (s: string) => Date.parse(s);
const m = { starts_at: "2027-01-10T12:00:00+00:00", expected_end_at: "2027-01-10T14:30:00+00:00", locked: false, message: null };
afterEach(() => localStorage.clear());

describe("maintenance notice (CR-147)", () => {
  it("uses zulu time, with the date for another UTC day", () => {
    expect(zulu(m.expected_end_at, at("2027-01-10T01:00:00Z"))).toBe("14:30 zulu (UTC)");
    expect(zulu(m.expected_end_at, at("2027-01-09T23:59:00Z"))).toBe("10 Jan 14:30 zulu (UTC)");
  });
  it("words each phase", () => {
    expect(maintenanceText(m, at("2027-01-10T10:00:00Z")).phase).toBe("planned");
    expect(maintenanceText({ ...m, locked: true }, at("2027-01-10T10:00:00Z")).phase).toBe("closed");
    expect(maintenanceText(m, at("2027-01-10T12:00:00Z"))).toMatchObject({ phase: "running", title: "System maintenance - estimated time of completion 14:30 zulu (UTC)" });
    expect(maintenanceText(m, at("2027-01-10T15:00:00Z")).title).toContain("longer than planned");
  });
  it("remembers a started window, forgets it when the server says it is over, keeps it when the server is silent", () => {
    rememberNotice(m);
    expect(rememberedNotice(at("2027-01-10T11:00:00Z"))).toBeNull();
    rememberNotice(undefined);
    expect(rememberedNotice(at("2027-01-10T13:00:00Z"))).toEqual(m);
    expect(rememberedNotice(at("2027-01-12T13:00:00Z"))).toBeNull();
    rememberNotice(null);
    expect(rememberedNotice(at("2027-01-10T13:00:00Z"))).toBeNull();
  });
  it("carries the optional admin message, empty counts as none", () => {
    expect(parseNotice({ ...m, message: "New server" })?.message).toBe("New server");
    for (const message of ["", "  ", 5, undefined]) expect(parseNotice({ ...m, message })?.message).toBeNull();
  });
  it("rejects malformed data", () => {
    for (const v of [null, undefined, 1, {}, { starts_at: "x", expected_end_at: "y" }]) expect(parseNotice(v)).toBeNull();
    localStorage.setItem("smoothsky.maintenance", "{broken");
    expect(rememberedNotice(at("2027-01-10T13:00:00Z"))).toBeNull();
  });
  it("reads and writes the admin inputs as UTC", () => {
    expect(toUtcInput(m.starts_at)).toBe("2027-01-10T12:00");
    expect(fromUtcInput("2027-01-10T12:00")).toBe("2027-01-10T12:00:00.000Z");
    expect(fromUtcInput("")).toBeNull();
  });
  it("recognises the refusals raised by the trigger", () => {
    expect(isMaintenanceRefusal("System maintenance starts at 12:00 zulu (UTC) and this flight would not land in time")).toBe(true);
    expect(isMaintenanceRefusal("Company is on vacation")).toBe(false);
  });
});
