import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

/**
 * CR-86 (docs/sql/0182): legal documents, consent versions, data export and account deletion.
 * The document TEXT lives in src/components/legal/content.tsx; the DB stores only versions and acceptances.
 * Publishing a new version: INSERT into public.legal_versions AND bump LEGAL_VERSIONS here in the same deploy.
 */
export const LEGAL_VERSIONS = { terms: "2026-12-18", privacy: "2026-12-26" } as const;
export type LegalDoc = keyof typeof LEGAL_VERSIONS;

// Controller identity and contact details (Privacy Policy art. 13 GDPR). Update here if they change.
export const LEGAL_OPERATOR = {
  name: "Maciej Zachara",
  address: "ul. Łopianowa 37, 81-589 Gdynia, Poland",
  email: "support@smoothsky.net",
  site: "https://smoothsky.net",
  discord: "https://discord.gg/Ptepd4dVNF",
  kofi: "https://ko-fi.com/smoothsky",
  minimumAge: 16,
} as const;

export const LEGAL_LINKS = [
  { to: "/terms", label: "Terms" },
  { to: "/privacy", label: "Privacy" },
  { to: "/cookies", label: "Cookies" },
  { to: "/supporter-terms", label: "Supporting SmoothSky" },
] as const;

export type LegalStatus = {
  current: Partial<Record<LegalDoc, { version: string; requires_acceptance: boolean; effective_at: string; summary: string | null }>>;
  accepted: Partial<Record<LegalDoc, string>>;
  needs: LegalDoc[];
  deletion: { status: "SCHEDULED"; requested_at: string; scheduled_for: string } | null;
};

/** One small RPC per session: staleTime 1 h, no focus refetch, no polling. Invalidated only by accept/delete actions. */
export const legalStatusQuery = queryOptions({
  queryKey: ["legal-status"],
  queryFn: async () => {
    const { data, error } = await supabase.rpc("legal_status" as never);
    if (error) throw error;
    return data as unknown as LegalStatus;
  },
  staleTime: 60 * 60_000,
  gcTime: 2 * 60 * 60_000,
  refetchOnWindowFocus: false,
  refetchInterval: false,
  retry: 1,
});

/** Metadata sent with supabase.auth.signUp; legal_status() turns it into consent rows on the first sign-in. */
export function signupLegalMetadata(now = new Date()) {
  return { legal_terms: LEGAL_VERSIONS.terms, legal_privacy: LEGAL_VERSIONS.privacy, legal_accepted_at: now.toISOString() };
}

export function fmtUtc(v: string | null | undefined) {
  return v ? new Date(v).toISOString().slice(0, 16).replace("T", " ") + " UTC" : "—";
}
