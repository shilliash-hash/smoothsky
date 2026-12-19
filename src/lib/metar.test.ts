import { describe, expect, it } from "vitest";
import { metarQueryUrl, parseMetar, pickStationReports } from "./metar";

describe("CR-85 parseMetar", () => {
  it("wind, gusts, visibility, ceiling, weather, temperature", () => {
    expect(parseMetar("METAR EPWA 191530Z 24018G32KT 210V270 3000 -SN BR BKN008 OVC015 M02/M04 Q1003 TEMPO 0800 +SN")).toEqual({
      wdir: 240, vfrom: 210, vto: 270, wspd: 18, wgst: 32, vis_m: 3000, ceil_ft: 800, wx: "-SN BR", temp_c: -2,
    });
  });
  it("variable sector of a light wind (the ENKB case)", () => {
    expect(parseMetar("ENKB 191920Z AUTO 10006KT 070V140 9999 NCD 08/M01 Q0992 RMK WIND 745FT 14014KT")).toMatchObject({ wdir: 100, vfrom: 70, vto: 140, wspd: 6, wgst: null, vis_m: 10000 });
    expect(parseMetar("ENKB 191920Z AUTO 10006KT 9999 NCD 08/M01 Q0992")).not.toHaveProperty("vfrom");
  });
  it("CAVOK and calm", () => {
    expect(parseMetar("EGLL 191520Z AUTO 00000KT CAVOK 08/03 Q1021 NOSIG")).toMatchObject({ wdir: null, wspd: 0, vis_m: 10000, ceil_ft: null, wx: null });
  });
  it("VRB and MPS", () => {
    expect(parseMetar("UUEE 191530Z VRB02MPS 9999 SCT020 M05/M08 Q1015")).toMatchObject({ wdir: null, wspd: 4, vis_m: 10000 });
    expect(parseMetar("UUEE 191530Z 18010MPS 9999 FEW020 M05/M08 Q1015")).toMatchObject({ wdir: 180, wspd: 19 });
  });
  it("US statute miles, fractions and vertical visibility", () => {
    expect(parseMetar("KBOS 191554Z 03012KT 1 1/2SM -FZRA BR VV004 M01/M02 A2992 RMK AO2")).toMatchObject({ vis_m: 2414, ceil_ft: 400, wx: "-FZRA BR" });
    expect(parseMetar("KDEN 191553Z 27025G38KT P6SM FEW100 10/M10 A3001")).toMatchObject({ vis_m: 9656, wgst: 38 });
    expect(parseMetar("KJFK 191551Z 36008KT M1/4SM FG VV001 05/05 A2990")).toMatchObject({ vis_m: 386, ceil_ft: 100, wx: "FG" });
  });
  it("remarks and trends never count as weather", () => {
    expect(parseMetar("KORD 191551Z 31010KT 10SM CLR 01/M05 A3010 RMK AO2 SLP199 TSB10")?.wx).toBeNull();
    expect(parseMetar("ENGM 191550Z 01005KT 9999 FEW030 M03/M06 Q1020 BECMG SN")?.wx).toBeNull();
  });
  it("thunderstorm tokens", () => {
    expect(parseMetar("LIRF 191550Z 22015KT 6000 TSRA SCT020CB 18/16 Q1008")?.wx).toBe("TSRA");
  });
  it("no wind group = not usable", () => {
    expect(parseMetar("EPWA 191530Z NIL")).toBeNull();
  });
});

describe("CR-85 pickStationReports", () => {
  const rows = [
    { icaoId: "EPMO", rawOb: "EPMO 191530Z 25010KT 9999 FEW030 05/01 Q1010", obsTime: 1766158200, lat: 52.45, lon: 20.65 },
    { icaoId: "EPWA", rawOb: "EPWA 191530Z 24020KT 9999 FEW030 05/01 Q1010", obsTime: 1766158200, lat: 52.17, lon: 20.97 },
    { icaoId: "EPWA", rawOb: "EPWA 191500Z 24018KT 9999 FEW030 05/01 Q1010", obsTime: 1766156400, lat: 52.17, lon: 20.97 },
    { icaoId: "BAD!", rawOb: "x", obsTime: 1 },
  ];
  it("prefers the airport's own station, newest first", () => {
    const r = pickStationReports(rows, "EPWA", 52.1657, 20.9671, 20);
    expect(r.map((o) => o.wspd)).toEqual([20, 18]);
    expect(r[0]?.nm).toBe(0);
  });
  it("falls back to the nearest station within the radius", () => {
    const r = pickStationReports(rows, "EPBC", 52.27, 20.91, 20);
    expect(r[0]?.station).toBe("EPWA");
    expect(pickStationReports(rows, "XXXX", 10, 10, 20)).toEqual([]);
  });
  it("tolerates junk", () => {
    expect(pickStationReports(null, "EPWA", 0, 0, 20)).toEqual([]);
    expect(pickStationReports([null, 1, "x"], "EPWA", 0, 0, 20)).toEqual([]);
  });
  it("bbox query", () => {
    expect(metarQueryUrl(52, 21, 20)).toBe("https://aviationweather.gov/api/data/metar?bbox=51.667,20.459,52.333,21.541&format=json&hours=3");
  });
});
