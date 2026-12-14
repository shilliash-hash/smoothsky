import { describe, expect, it } from 'vitest';
import { matchesRegistrationRule, normalizeRegistration, registrationRule } from './registration-rules';

describe('registration fallback', () => {
  it('uses VP- and exactly three uppercase letters for an unknown country', () => {
    expect(registrationRule([], 'XX')).toMatchObject({ prefix: 'VP-', suffix_pattern: '[A-Z]{3}', suffix_length: 3, alphabet: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ' });
  });
  it('preserves an existing Canadian rule', () => {
    const rule = { country: 'CA', prefix: 'C-F', suffix_pattern: '[A-Z]{3}', suffix_length: 3, alphabet: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ' };
    expect(registrationRule([rule], 'CA')).toBe(rule);
  });
});
describe('CR-66 buyout registration pre-check', () => {
  const pl = { country: 'PL', prefix: 'SP-', suffix_pattern: '[A-Z]{3}', suffix_length: 3, alphabet: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ' };
  it('accepts the country format case-insensitively and trimmed', () => {
    expect(matchesRegistrationRule(pl, ' sp-abc ')).toBe(true);
    expect(normalizeRegistration(' sp-abc ')).toBe('SP-ABC');
  });
  it('rejects a foreign prefix, wrong length and empty input', () => {
    expect(matchesRegistrationRule(pl, 'D-EABC')).toBe(false);
    expect(matchesRegistrationRule(pl, 'SP-ABCD')).toBe(false);
    expect(matchesRegistrationRule(pl, '')).toBe(false);
  });
  it('escapes regex characters in the prefix', () => {
    expect(matchesRegistrationRule({ prefix: 'C-F', suffix_pattern: '[A-Z]{3}' }, 'C-FABC')).toBe(true);
    expect(matchesRegistrationRule({ prefix: '9H-', suffix_pattern: '[A-Z]{3}' }, '9H-ABC')).toBe(true);
  });
});
