import { describe, expect, it } from 'vitest';
import { fuelSignal } from './dispatch-deals';
describe('fuelSignal', () => {
  it('flags cheaper origin fuel as tankering', () => expect(fuelSignal({ icao: 'ENVA', tankering_savings_per_gal: 1.16, destination_fuel_available: true })).toBe('tankering'));
  it('no marker when destination is not more expensive', () => expect(fuelSignal({ icao: 'ENVA', tankering_savings_per_gal: 0, destination_fuel_available: true })).toBeNull());
  it('no fuel at destination wins over price', () => expect(fuelSignal({ icao: 'X', tankering_savings_per_gal: 2, destination_fuel_available: false })).toBe('no-fuel'));
});

import { fuelRowFromDeal as rowFromDeal } from "./dispatch-deals";
import { describe as d2, it as i2, expect as e2 } from "vitest";
d2("fuelRowFromDeal", () => {
  i2("reads the droplet from the list row itself", () => {
    e2(rowFromDeal({ icao: "EFOU", tankering_savings_per_gal: 0.09, destination_fuel_available: true })).toEqual({ icao: "EFOU", tankering_savings_per_gal: 0.09, destination_fuel_available: true });
    e2(rowFromDeal({ icao: "EFOU" })).toBeUndefined();
  });
});
