import { createFileRoute } from "@tanstack/react-router";
import { serveAirportDiagram } from "@/lib/airport-diagram-serve.server";

/** CR-44: public, cacheable Airport Diagram JSON (edge cache → R2 → one-time Overpass bake). No auth, no user data. */
export const Route = createFileRoute("/api/public/airport-diagram/$icao")({
  server: { handlers: { GET: async ({ request, params }) => serveAirportDiagram(request, params.icao) } },
});
