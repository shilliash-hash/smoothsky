import { z } from "zod";

const commissionRange = z.object({
  min: z.number().finite().min(0).max(100),
  max: z.number().finite().min(0).max(100),
  default: z.number().finite().min(0).max(100),
}).refine(r => r.min <= r.default && r.default <= r.max, "Default must be within the commission range");
export const recruitmentSchema = z.object({ roster: commissionRange, freelance: commissionRange });
export const defaultRecruitment = recruitmentSchema.parse({
  roster: { min: 35, max: 50, default: 40 },
  freelance: { min: 20, max: 30, default: 25 },
});
export function recruitmentSettings(value: unknown) {
  return recruitmentSchema.parse(value ?? defaultRecruitment);
}
/** CR-58 (docs/sql/0143): one recruitment mode for Roster and Freelance. */
export const HIRING_MODES = ["closed", "approval", "open"] as const;
export type HiringMode = (typeof HIRING_MODES)[number];
export const hiringModeSchema = z.enum(HIRING_MODES);
export const hiringSchema = z.object({ mode: hiringModeSchema, roster: z.number().finite().min(0).max(100), freelance: z.number().finite().min(0).max(100) });
/** Mirrors the SQL limits: message/reply ≤ 280 characters, control characters collapsed server-side. */
export const RECRUITMENT_TEXT_MAX = 280;
export const recruitmentTextSchema = z.string().trim().max(RECRUITMENT_TEXT_MAX, `Keep it under ${RECRUITMENT_TEXT_MAX} characters`).optional();
export function validateHiring(value: z.infer<typeof hiringSchema>, settings: z.infer<typeof recruitmentSchema>) {
  const data = hiringSchema.parse(value);
  for (const mode of ["roster", "freelance"] as const) {
    if (data[mode] < settings[mode].min || data[mode] > settings[mode].max)
      throw new Error(`${mode === "roster" ? "Roster" : "Freelance"} commission must be ${settings[mode].min}–${settings[mode].max}%`);
  }
  return data;
}