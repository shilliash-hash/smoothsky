import { createFileRoute } from "@tanstack/react-router";

/** CR-90: public POST endpoint of the "Request beta access" form (no cache, fixed path so a Cloudflare WAF rate-limit rule can target it). */
export const Route = createFileRoute("/api/public/beta-request")({
  server: { handlers: { POST: async ({ request }) => (await import("@/lib/beta-request.server")).handleBetaRequest(request) } },
});
