import { describe, expect, it } from 'vitest';
import { fuelSignal } from './dispatch-deals';
describe('fuelSignal', () => {
  it('flags cheaper origin fuel as tankering', () => expect(fuelSignal({ icao: 'ENVA', tankering_savings_per_gal: 1.16, destination_fuel_available: true })).toBe('tankering'));
  it('no marker when destination is not more expensive', () => expect(fuelSignal({ icao: 'ENVA', tankering_savings_per_gal: 0, destination_fuel_available: true })).toBeNull());
  it('no fuel at destination wins over price', () => expect(fuelSignal({ icao: 'X', tankering_savings_per_gal: 2, destination_fuel_available: false })).toBe('no-fuel'));
});
