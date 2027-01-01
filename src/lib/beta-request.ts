import { z } from "zod";

// CR-90 (docs/sql/0185): public join form. Shared by the page and the Worker endpoint.
/** CR-140: the one label for joining (landing button, form title and submit button, page title). Change it only here. */
export const JOIN_LABEL = "Join SmoothSky";
export const BETA_SIMS = [
  { value: "MSFS2024", label: "Microsoft Flight Simulator 2024" },
  { value: "MSFS2020", label: "Microsoft Flight Simulator 2020" },
  { value: "XPLANE12", label: "X-Plane 12" },
  { value: "OTHER", label: "Other / not sure yet" },
] as const;
export const BETA_HEARD = ["Discord", "Reddit", "YouTube", "A friend", "Search engine", "Flight Card link", "Other"] as const;
export const BETA_MIN_FILL_MS = 3000;
export const BETA_TURNSTILE_ACTION = "beta_request";

export const betaRequestSchema = z.object({
  email: z.string().trim().toLowerCase().max(254).regex(/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/),
  sim: z.enum(["MSFS2020", "MSFS2024", "XPLANE12", "OTHER"]).optional(),
  discord: z.string().trim().transform((v) => v.replace(/^@+/, "").trim()).pipe(z.string().min(2).max(40)), // CR-113: how the admin finds the person on our server
  heard: z.string().trim().max(200).optional(),
  ref: z.string().trim().max(40).regex(/^[A-Za-z0-9_-]*$/).optional(),
  message: z.string().trim().max(500).optional(),
  token: z.string().min(1).max(2048),
  website: z.string().max(200).optional(), // honeypot: a human never fills it
  elapsedMs: z.number().int().min(0).max(86_400_000).optional(), // time spent on the form, client-reported (weak signal)
});
export type BetaRequestInput = z.infer<typeof betaRequestSchema>;

/** What the page learns. `ok` is the same answer for a new, known, approved or rejected address (no enumeration). */
export type BetaRequestStatus = "ok" | "closed" | "limited" | "off" | "invalid" | "error";
