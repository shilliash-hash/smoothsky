import { z } from "zod";

export const flightNumberSchema = z.string().trim().toUpperCase().refine(
  (value) => value === "" || /^[A-Z][A-Z0-9]{2,7}$/.test(value),
  "Flight number must contain 3–8 letters or digits and start with a letter",
);