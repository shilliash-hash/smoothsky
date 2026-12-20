import { createFileRoute } from "@tanstack/react-router";
import { LegalPage, legalHead } from "@/components/legal/LegalPage";
import { CookiesContent } from "@/components/legal/content";
import { LEGAL_VERSIONS } from "@/lib/legal";

// CR-86: static public page (no reads). Text: src/components/legal/content.tsx.
export const Route = createFileRoute("/cookies")({
  head: () => legalHead("Cookies and local storage", "SmoothSky uses no tracking or advertising cookies; only strictly necessary storage and your preferences.", "/cookies"),
  component: () => <LegalPage title="Cookies and local storage" updated={LEGAL_VERSIONS.privacy}><CookiesContent /></LegalPage>,
});
