import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import L from "leaflet";
import type { Operations, Airport } from "@/lib/operations";
import { liveRadarPosition, liveRadarRouteQuery, type LiveRadarFlight } from '@/lib/live-radar';
import type { WorldActivity } from '@/lib/radar-world';
import { fuelLabel } from "@/lib/fleet-rules";
import { routeWaypointsSchema } from "@/lib/route-waypoints";
import { drawRoute } from "./route-layer";
import { fboServices, type FboRegistryAirport } from "@/lib/fbo-registry";
import { cargoPoolLabel, cargoPoolQuery } from "@/lib/cargo-pool";
import {
  distanceNm,
  rangeRing,
  routeArc,
} from "@/lib/dispatch-engine";
export default function RadarMap({
  data,
  flights,
  worldActivity,
  focusedFlight,
  airportFilter,
  selected,
  rangeOnly,
  layers,
  densities,
  usableRangePct = 0.75,
  onAirport,
  onFlight,
  fboRegistry = null,
  onFboAirport,
  onMapClick,
}: {
  data: Operations;
  flights: LiveRadarFlight[];
  worldActivity: WorldActivity[];
  focusedFlight: string | null;
  airportFilter: string[];
  selected: string;
  rangeOnly: boolean;
  layers: { pax: boolean; activity: boolean; flights: boolean };
  densities: { avgas: number; jeta: number };
  usableRangePct?: number;
  onAirport: (a: Airport) => void;
  onFlight: (f: LiveRadarFlight) => void;
  /** CR-35: public FBO registry (null = layer off / not loaded). */
  fboRegistry?: FboRegistryAirport[] | null;
  /** One flag per FBO airport (own and/or registry): toggles the unified airport panel. */
  onFboAirport?: (icao: string) => void;
  onMapClick?: () => void;
}) {
  const queryClient = useQueryClient();
  const div = useRef<HTMLDivElement>(null);
  const { data: focusedRoute = null } = useQuery(liveRadarRouteQuery(focusedFlight));
  const map = useRef<L.Map | null>(null);
  const airportLayer = useRef<L.LayerGroup | null>(null);
  const flightLayer = useRef<L.LayerGroup | null>(null);
  const fboLayer = useRef<L.LayerGroup | null>(null);
  const airportPopup = useRef<L.Popup | null>(null);
  const popupAirport = useRef<string | null>(null);
  const center = useRef("");
  const [zoom, setZoom] = useState(5);
  const [view, setView] = useState(0);
  useEffect(() => {
    const f = flights.find(f => f.id === focusedFlight);
    if (!f || !map.current) return;
    const p = liveRadarPosition(f, Date.now());
    if (p) map.current.panTo([p.lat, p.lon]);
  }, [focusedFlight]);
  // CR-35: ONE flag per FBO airport = own bases + public registry (amber when the player has an FBO there).
  // Own layer, rebuilt only when the (15 min cached) registry or own bases change; never with the 60 s flight data.
  const fboFlags = useMemo(() => {
    const flags = new Map<string, { icao: string; lat: number; lon: number; n: number; mine: boolean; services: string }>();
    for (const a of fboRegistry ?? []) flags.set(a.icao, { icao: a.icao, lat: a.lat, lon: a.lon, n: a.n, mine: false, services: fboServices(a) });
    for (const b of data.bases) {
      const f = flags.get(b.airport_icao), p = data.airports.find(x => x.icao === b.airport_icao);
      if (f) f.mine = true; else if (p) flags.set(p.icao, { icao: p.icao, lat: p.lat, lon: p.lon, n: 1, mine: true, services: b.base_type === "MAIN" ? "HQ" : "" });
    }
    return flags;
  }, [fboRegistry, data.bases, data.airports]);
  const flagClick = useRef(onFboAirport); flagClick.current = onFboAirport;
  const mapClick = useRef(onMapClick); mapClick.current = onMapClick;
  useEffect(() => {
    const layer = fboLayer.current;
    if (!layer) return;
    layer.clearLayers();
    for (const f of fboFlags.values()) {
      const tone = f.mine ? "border-amber text-amber" : "border-primary text-primary";
      L.marker([f.lat, f.lon], { icon: L.divIcon({ className: "radar-fob-marker", iconSize: [26, 26], iconAnchor: [13, 40],
        html: `<span class="flex h-6 min-w-6 items-center justify-center border bg-panel px-1 text-[11px] font-semibold ${tone}">${f.n > 1 ? `⚑${f.n}` : "⚑"}</span>` }) })
        .bindTooltip(`${f.icao} · ${f.mine ? "Your FBO" : "FBO"}${f.n > 1 ? ` · ${f.n} companies` : ""}${f.services ? ` · ${f.services}` : ""}`)
        .on("click", (e) => { L.DomEvent.stopPropagation(e); flagClick.current?.(f.icao); }).addTo(layer);
    }
  }, [fboFlags]);
  useEffect(() => {
    if (!div.current) return;
    const m = L.map(div.current, { preferCanvas: false }).setView([50, 15], 5);
    map.current = m;
    airportPopup.current = L.popup();
    m.on("zoomend", () => setZoom(m.getZoom()));
    m.on("moveend", () => setView(v => v + 1));
    m.on("click", () => mapClick.current?.());
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "© OpenStreetMap contributors",
      maxZoom: 18,
    }).addTo(m);
    airportLayer.current = L.layerGroup().addTo(m);
    flightLayer.current = L.layerGroup().addTo(m);
    fboLayer.current = L.layerGroup().addTo(m);
    const resize = new ResizeObserver(() => m.invalidateSize());
    resize.observe(div.current);
    return () => {
      resize.disconnect();
      m.remove();
      map.current = null;
      airportPopup.current = null;
    };
  }, []);
  useEffect(() => {
    const m = map.current;
    const layer = airportLayer.current;
    if (!m || !layer) return;
    layer.clearLayers();
    const root = getComputedStyle(document.documentElement);
    const primary = root.getPropertyValue("--primary").trim(),
      amber = root.getPropertyValue("--amber").trim(),
      range = root.getPropertyValue("--radar-range").trim(),
      activity = root.getPropertyValue("--radar-activity").trim();
    const metrics = new Map(data.metrics.map((x) => [x.icao, x]));
    const world = new Map(worldActivity.map(x => [x.icao, x]));
    const groundPorts = new Set(data.fleet.filter(f => f.status !== 'EN_ROUTE').map(f => f.location_icao));
    for (const row of worldActivity) if (row.grounded_aircraft_count > 0) groundPorts.add(row.icao);
    const allowedPorts = new Set(airportFilter);
    const f = data.fleet.find((f) => f.id === selected);
    const origin = data.airports.find((a) => a.icao === f?.location_icao);
    const ferryRadius = f?.type?.range_nm ?? 0;
    const radius = Math.floor(ferryRadius * usableRangePct);
    if (origin && center.current !== selected) {
      m.setView([origin.lat, origin.lon], 6);
      center.current = selected;
    }
    if (origin && ferryRadius > radius)
      L.geoJSON(rangeRing(origin, ferryRadius), {
        style: { color: amber, weight: 1.5, fillOpacity: 0, dashArray: "5 6" },
      }).bindTooltip(`Ferry range (empty) · ${Math.round(ferryRadius)} NM`, { sticky: true }).addTo(layer);
    if (origin && radius > 0)
      L.geoJSON(rangeRing(origin, radius), {
        style: { color: range, weight: 2, fillOpacity: 0.05 },
      }).bindTooltip(`Max range · ${radius} NM · payload reduced by MTOW`, { sticky: true }).addTo(layer);
    const gaugePositions: L.Point[] = [];
    const airports = [...data.airports].sort((a, b) => {
      const aGrounded = groundPorts.has(a.icao);
      const bGrounded = groundPorts.has(b.icao);
      return Number(bGrounded) - Number(aGrounded) || b.size - a.size || a.icao.localeCompare(b.icao);
    });
    for (const a of airports) {
      if (!allowedPorts.has(a.icao)) continue;
      if (!m.getBounds().pad(0.1).contains([a.lat, a.lon])) continue;
      const reachable = !origin || distanceNm(origin, a) <= radius;
      if (rangeOnly && !reachable) continue;
      const grounded = groundPorts.has(a.icao);
      const metric = metrics.get(a.icao);
      const ratio = Math.min(
        1,
        Number(metric?.pax_stock ?? 0) / Math.max(1, Number(metric?.pax_capacity ?? 1)),
      );
      const ops = Number(world.get(a.icao)?.flights_7d ?? metric?.operations_7d ?? 0);
      const popup = document.createElement("div");
      const title = document.createElement("strong");
      title.textContent = `${a.icao} · ${a.name}`;
      popup.append(title);
      for (const text of [
        `Size ${a.size} · Dev ${a.development_level} · Runway ${a.longest_runway_ft ?? "Unknown"} ft`,
        `Passengers: ${Math.floor(Number(metric?.pax_stock ?? 0))} / ${Math.round(Number(metric?.pax_capacity ?? 0))}`,
        `100LL stock: ${fuelLabel(Number(metric?.avgas_stock ?? 0), densities.avgas)}`,
        `Jet-A1 stock: ${fuelLabel(Number(metric?.jeta_stock ?? 0), densities.jeta)}`,
        `${ops} operations · last 7 days`,
        `${world.get(a.icao)?.grounded_aircraft_count ?? 0} aircraft on ground worldwide`,
      ]) {
        const line = document.createElement("div");
        line.textContent = text;
        popup.append(line);
        if (text.startsWith("Passengers:")) {
          const cargoLine = document.createElement("div");
          const cached = queryClient.getQueryData(cargoPoolQuery(a.icao).queryKey);
          cargoLine.textContent = cached ? `Cargo: ${cargoPoolLabel(cached)}` : "Cargo: …";
          cargoLine.dataset['cargoPool'] = a.icao;
          popup.append(cargoLine);
        }
      }
      if (popupAirport.current === a.icao && airportPopup.current?.isOpen()) {
        airportPopup.current.setContent(popup);
      }
      const openAirport = () => {
        popupAirport.current = a.icao;
        airportPopup.current?.setLatLng([a.lat, a.lon]).setContent(popup).openOn(m);
        const updateCargo = (text: string) => {
          if (popupAirport.current !== a.icao || !airportPopup.current?.isOpen()) return;
          // The radar may have rebuilt the marker layers since this request started.
          // Always update the live popup, never the detached element captured on click.
          const line = airportPopup.current.getElement()?.querySelector<HTMLElement>(`[data-cargo-pool="${a.icao}"]`);
          if (line) line.textContent = text;
        };
        const cached = queryClient.getQueryData(cargoPoolQuery(a.icao).queryKey);
        if (cached) updateCargo(`Cargo: ${cargoPoolLabel(cached)}`);
        void queryClient.fetchQuery(cargoPoolQuery(a.icao))
          .then(p => updateCargo(`Cargo: ${cargoPoolLabel(p)}`))
          .catch(() => {
            const retained = queryClient.getQueryData(cargoPoolQuery(a.icao).queryKey);
            updateCargo(retained ? `Cargo: ${cargoPoolLabel(retained)}` : "Cargo: unavailable");
          });
        onAirport(a);
      };
      // FBO airports open the unified panel (no map popup); other airports keep the popup.
      const clickAirport = (e: L.LeafletMouseEvent) => {
        L.DomEvent.stopPropagation(e);
        if (fboFlags.has(a.icao)) flagClick.current?.(a.icao); else openAirport();
      };
      const marker = L.circleMarker([a.lat, a.lon], {
        radius: grounded
          ? 7
          : zoom < 7
            ? Math.max(1.5, a.size / 2)
            : layers.pax
              ? 3 + ratio * 5
              : Math.max(2, a.size / 1.5),
        color: grounded ? amber : primary,
        weight: 1,
        fillOpacity: reachable ? 0.45 : 0.08,
        opacity: reachable ? 0.9 : 0.2,
        className: "",
      })
        .bindTooltip(`${a.icao} · ${a.name}`, { direction: "top" })
        .on("click", clickAirport)
        .addTo(layer);
      if (layers.activity && ops > 0) {
        L.circleMarker([a.lat, a.lon], {
          radius: zoom >= 7 && layers.pax ? 28 : 11,
          color: activity,
          weight: 2,
          fill: false,
          opacity: reachable ? 0.8 : 0.15,
          interactive: false,
          className: "radar-hotspot",
        }).addTo(layer);
      }
      const point = m.latLngToContainerPoint([a.lat, a.lon]);
      const hasGaugeSpace = gaugePositions.every(previous => previous.distanceTo(point) >= 56);
      if (layers.pax && (zoom >= 7 || grounded) && hasGaugeSpace) {
        gaugePositions.push(point);
        const circumference = 2 * Math.PI * 19;
        L.marker([a.lat, a.lon], {
          icon: L.divIcon({ className: "radar-pax-gauge", iconSize: [48, 48], iconAnchor: [24, 24],
            html: `<svg width="48" height="48" viewBox="0 0 48 48" role="img" aria-label="Passenger pool ${Math.round(ratio * 100)} percent"><circle class="gauge-track" cx="24" cy="24" r="19" stroke-width="4"/><circle class="gauge-value" cx="24" cy="24" r="19" stroke-width="4" stroke-dasharray="${ratio * circumference} ${circumference}" transform="rotate(-90 24 24)"/><text x="24" y="28">${Math.round(ratio * 100)}%</text></svg>` }),
          opacity: reachable ? 1 : 0.25,
        }).bindTooltip(`${a.icao} · ${Math.floor(Number(metric?.pax_stock ?? 0))} / ${Math.round(Number(metric?.pax_capacity ?? 0))} passengers`).on("click", clickAirport).addTo(layer);
      }
      marker.getElement()?.setAttribute("aria-label", `${a.icao} airport`);
    }
  }, [
    data.airports,
    worldActivity,
    airportFilter,
    data.fleet,
    data.metrics,
    fboFlags,
    selected,
    rangeOnly,
    layers.pax,
    layers.activity,
    onAirport,
    zoom,
    view,
    densities.avgas,
    densities.jeta,
  ]);
  useEffect(() => {
    const layer = flightLayer.current;
    if (!layer) return;
    const draw = () => {
      layer.clearLayers();
      if (!layers.flights) return;
      const root = getComputedStyle(document.documentElement);
      for (const f of flights) {
        const a = { lat: f.origin_lat, lon: f.origin_lon },
          b = { lat: f.destination_lat, lon: f.destination_lon };
        const p = liveRadarPosition(f, Date.now());
        const planned = f.id === focusedFlight ? routeWaypointsSchema.safeParse(focusedRoute) : null;
        if (planned?.success) drawRoute(layer, planned.data, f.status === "EN_ROUTE" ? p : null);
        else L.geoJSON(routeArc(a, b), {
          style: {
             color: root.getPropertyValue(f.is_own ? "--primary" : "--amber").trim(),
            weight: 2,
            opacity: 0.7,
            dashArray: "4 5",
          },
        }).addTo(layer);
        if (!p) continue;
        L.marker([p.lat, p.lon], {
          icon: L.divIcon({
            className: `radar-plane${f.is_own ? ' radar-plane-own' : ''}${f.status === 'DISPATCHED' ? ' radar-plane-dispatched' : ''}`,
            html: `<span style="display:block;transform:rotate(${p.heading - 90}deg)">✈</span>`,
            iconSize: [24, 24],
            iconAnchor: [12, 12],
          }),
        })
          .bindTooltip(() => {
            const label = document.createElement("span");
            label.textContent = `${f.is_own ? 'YOUR FLIGHT · ' : ''}${f.airline_name} · ${f.flight_number} · ${f.registration} · ${f.origin_icao} → ${f.destination_icao} · ${f.status}`;
            return label;
          })
          .on("click", () => onFlight(f))
          .addTo(layer);
      }
    };
    draw();
    const timer = setInterval(draw, 1000);
    return () => clearInterval(timer);
  }, [flights, onFlight, layers.flights, focusedFlight, focusedRoute]);
  return (
    <div
      ref={div}
      aria-label="SmoothSky operational radar map"
      className="h-[600px] w-full min-w-0 md:h-[680px]"
    />
  );
}
