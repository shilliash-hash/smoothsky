import { createFileRoute } from "@tanstack/react-router";
import { acceptAirportDiagram, serveAirportDiagram } from "@/lib/airport-diagram-serve.server";

/** CR-44: public, cacheable Airport Diagram JSON (edge cache → R2 → one-time Overpass bake). GET is public; POST (client-assisted bake) needs a signed-in user. */
export const Route = createFileRoute("/api/public/airport-diagram/$icao")({
  server: { handlers: { GET: async ({ request, params }) => serveAirportDiagram(request, params.icao), POST: async ({ request, params }) => acceptAirportDiagram(request, params.icao) } },
});
