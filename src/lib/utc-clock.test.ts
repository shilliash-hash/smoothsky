import { describe, expect, it } from "vitest";
import { localTime, utcDate, utcHands, utcOffsetLabel, utcTime } from "./utc-clock";

const at = Date.UTC(2027, 0, 2, 15, 30, 5);

describe("CR-149 UTC clock", () => {
  it("formats UTC time and date regardless of the device time zone", () => {
    expect(utcTime(at)).toEqual({ hhmm: "15:30", ss: "05" });
    expect(utcDate(at)).toBe("Sat 02 Jan");
    expect(utcDate(Date.UTC(2027, 0, 2, 23, 59, 59))).toBe("Sat 02 Jan");
  });
  it("turns the hands on a 12-hour dial", () => {
    expect(utcHands(Date.UTC(2027, 0, 2, 15, 0, 0))).toEqual({ hour: 90, minute: 0, second: 0 });
    expect(utcHands(Date.UTC(2027, 0, 2, 18, 30, 15))).toEqual({
      hour: 195.125,
      minute: 181.5,
      second: 90,
    });
  });
  it("labels offsets, including half hours", () => {
    expect([0, -60, 300, -330, 210].map(utcOffsetLabel)).toEqual([
      "UTC",
      "UTC+1",
      "UTC−5",
      "UTC+5:30",
      "UTC−3:30",
    ]);
  });
  it("shows local time only when it differs from UTC", () => {
    expect(localTime(at, 0)).toBeNull();
    expect(localTime(at, 480)).toEqual({ hhmm: "07:30", offset: "UTC−8" });
    expect(localTime(at, -540)).toEqual({ hhmm: "00:30", offset: "UTC+9" });
  });
});
