import { createFileRoute } from "@tanstack/react-router";
import { LegalPage, legalHead } from "@/components/legal/LegalPage";
import { SupporterTermsContent } from "@/components/legal/content";
import { LEGAL_VERSIONS } from "@/lib/legal";

// CR-86: static public page (no reads). Text: src/components/legal/content.tsx.
export const Route = createFileRoute("/supporter-terms")({
  head: () => legalHead("Supporting SmoothSky", "Voluntary Ko-fi support: a cosmetic badge only, no pay-to-win, 14-day refunds.", "/supporter-terms"),
  component: () => <LegalPage title="Supporting SmoothSky" updated={LEGAL_VERSIONS.terms}><SupporterTermsContent /></LegalPage>,
});
