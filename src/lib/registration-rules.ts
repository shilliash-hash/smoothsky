export const REGISTRATION_FALLBACK = {
  prefix: 'VP-', suffix_pattern: '[A-Z]{3}', suffix_length: 3,
  alphabet: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', source: 'SmoothSky emergency fallback',
};

export function registrationRule<T extends { country: string; prefix: string; suffix_pattern: string; suffix_length: number; alphabet: string }>(rules: T[], country: string | undefined) {
  return rules.find(rule => rule.country === country) ?? { ...REGISTRATION_FALLBACK, country: country ?? '' };
}
/** Client-side pre-check of a requested registration (the server repeats it in SQL, incl. the DE/FR type letter). */
export function normalizeRegistration(value: string) { return value.trim().toUpperCase(); }
export function matchesRegistrationRule(rule: { prefix: string; suffix_pattern: string }, value: string) {
  const candidate = normalizeRegistration(value);
  if (!candidate || candidate.length > 12) return false;
  const prefix = rule.prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  try { return new RegExp(`^${prefix}(${rule.suffix_pattern})$`).test(candidate); } catch { return false; }
}
