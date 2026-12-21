import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import L from "leaflet";
import { liveRadarPosition, liveRadarRouteQuery, type LiveRadarFlight } from "@/lib/live-radar";
import { routeWaypointsSchema } from "@/lib/route-waypoints";
import { drawRoute } from "./route-layer";
import { distanceNm, rangeRing, routeArc } from "@/lib/dispatch-engine";
import {
  placeLabels,
  radarBand,
  radarImportance,
  RADAR_MAX_LABELS,
  type RadarBounds,
  type RadarCellAirport,
} from "@/lib/radar-cells";
import type { SupplyZone } from "@/lib/supply";
import type { SpecialOpsMapRow } from "@/lib/airport-development";
import { pctLabel, type HubConnection } from "@/lib/hub-connections";
import { HUB_CONNECTION_SVG } from "@/components/game/HubConnectionIcon";
import { boomState, boomText, type AirportBoom, type BoomState } from "@/lib/airport-booms";
import type { RadarLayerState } from "@/lib/radar-layers";

// CR-57 — readable, cheap radar map:
//  * every airport is a dot on ONE canvas (no SVG node per airport, no pulsing rings, no circular gauges);
//  * only important airports get a square tile (ICAO, tier, FBO, PAX bar, traffic, parked) or a small chip, placed with
//    screen-space collision (max RADAR_MAX_LABELS), recomputed once per pan/zoom, never on a timer;
//  * flights: markers built when the 60 s flight list changes, positions moved every 5 s (no rebuild every second);
//  * crisis zones from the cached supply-zones query (no extra request).
//  * CR-65 Airport Special Ops: a pulsing beacon at the origin (a few DOM markers, CSS animation on the compositor, no
//    redraw loop), a hollow marker at the destination and a dotted great-circle line on the canvas; Leaflet repositions them
//    on pan/zoom only. Rows come from the 15-min special-ops query; reduced motion = static dot.

export type RadarMapAirport = RadarCellAirport & { mine: boolean; hq: boolean; boom?: BoomState };
export type RadarRange = {
  key: string;
  origin: { lat: number; lon: number };
  ferry: number;
  usable: number;
} | null;
/** CR-82: map opens clean (tiles / dots / flights off); see radar-layers.ts. */
export type RadarLayers = RadarLayerState;
const GEAR = "\u2699\uFE0E";

const TILE = { w: 132, h: 66 },
  CHIP = { w: 80, h: 20 };
const FLIGHT_TICK_MS = 5000;
// Tiers: 1 = bush/GA strip … 7 = major hub.
const DOT_RADIUS: Record<number, number> = { 7: 4.5, 6: 4, 5: 3.4, 4: 2.8, 3: 2.3, 2: 2, 1: 1.8 };

const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );
const css = (name: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const paxBar = (pct: number | null, mini = false) =>
  pct == null
    ? `<span class="rt-bar${mini ? " mini" : ""} empty"></span>`
    : `<span class="rt-bar${mini ? " mini" : ""}"><i class="${pct >= 85 ? "hot" : ""}" style="width:${Math.max(0, Math.min(100, pct))}%"></i></span>`;

function tileHtml(a: RadarMapAirport, selected: boolean, dim: boolean, showFbo: boolean) {
  const fbo =
    showFbo && (a.mine || a.fbo_n > 0)
      ? `<span class="rt-fbo${a.mine ? " own" : ""}">⚑${a.hq ? "HQ" : a.fbo_n > 1 ? a.fbo_n : ""}</span>`
      : "";
  return `<div class="rt-tile${a.mine ? " mine" : ""}${selected ? " sel" : ""}${dim ? " dim" : ""}" role="button" aria-label="${esc(a.icao)} airport">
<div class="rt-r1"><b>${esc(a.icao)}</b><span class="rt-tier">T${a.size}</span>${(a.dev_level ?? 1) > 1 ? `<span class="rt-dev" title="Airport development level">L${a.dev_level}</span>` : ""}${a.boom ? `<span class="rt-gear${a.boom === 1 ? " building" : ""}" title="${a.boom === 1 ? "Production Boom building" : "Production Boom active"}">${GEAR}</span>` : ""}${fbo}</div>
<div class="rt-name">${esc(a.name)}</div>
<div class="rt-r3"><span class="rt-lbl">PAX</span>${paxBar(a.pax_pct)}<span class="rt-pct">${a.pax_pct == null ? "—" : `${a.pax_pct}%`}</span></div>
<div class="rt-r4"><span>↕ ${a.ops_7d}/7d</span><span class="${a.parked ? "" : "rt-zero"}">▣ ${a.parked}</span></div></div>`;
}
const chipHtml = (a: RadarMapAirport, dim: boolean) =>
  `<div class="rt-chip${a.mine ? " mine" : ""}${dim ? " dim" : ""}" role="button" aria-label="${esc(a.icao)} airport"><b>${esc(a.icao)}</b>${a.boom ? `<span class="rt-gear${a.boom === 1 ? " building" : ""}">${GEAR}</span>` : ""}${paxBar(a.pax_pct, true)}</div>`;

function flightLabel(f: LiveRadarFlight) {
  const parts = [f.flight_number ?? f.registration];
  if (f.execution_source === "ACARS_AGENT" && typeof f.last_altitude_ft === "number")
    parts.push(`FL${String(Math.max(0, Math.round(f.last_altitude_ft / 100))).padStart(3, "0")}`);
  if (typeof f.last_groundspeed_kts === "number")
    parts.push(`${Math.round(f.last_groundspeed_kts)} kt`);
  return parts.join(" · ");
}

export default function RadarMap({
  airports,
  flights,
  focusedFlight,
  selectedAirport,
  range,
  rangeOnly,
  layers,
  zones,
  specialOps = [],
  booms = [],
  hubConnections,
  boomRate = 0.3,
  onAirport,
  onFlight,
  onSpecialOp,
  onMapClick,
  onViewport,
  overlay,
}: {
  airports: RadarMapAirport[];
  flights: LiveRadarFlight[];
  focusedFlight: string | null;
  selectedAirport: string | null;
  range: RadarRange;
  rangeOnly: boolean;
  layers: RadarLayers;
  zones: SupplyZone[];
  specialOps?: SpecialOpsMapRow[];
  booms?: AirportBoom[];
  hubConnections?: HubConnection[] | undefined;
  boomRate?: number;
  onAirport: (icao: string) => void;
  onFlight: (f: LiveRadarFlight) => void;
  onSpecialOp?: (id: string) => void;
  onMapClick?: () => void;
  /** Reported after every pan/zoom (and once on mount): the page turns it into grid cells. */
  onViewport: (view: { zoom: number; bounds: RadarBounds }) => void;
  overlay?: ReactNode;
}) {
  const div = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const canvas = useRef<L.Canvas | null>(null);
  const dotLayer = useRef<L.LayerGroup | null>(null);
  const labelLayer = useRef<L.LayerGroup | null>(null);
  const rangeLayer = useRef<L.LayerGroup | null>(null);
  const zoneLayer = useRef<L.LayerGroup | null>(null);
  const flightLayer = useRef<L.LayerGroup | null>(null);
  const routeLayer = useRef<L.LayerGroup | null>(null);
  const opsLayer = useRef<L.LayerGroup | null>(null);
  const boomLayer = useRef<L.LayerGroup | null>(null);
  const hubLayer = useRef<L.LayerGroup | null>(null);
  const centered = useRef("");
  const [frame, setFrame] = useState(0);
  const [zoom, setZoom] = useState(5);
  const { data: focusedRoute = null } = useQuery(liveRadarRouteQuery(focusedFlight));
  const closeZoom = zoom >= 7;

  const cb = useRef({ onAirport, onFlight, onSpecialOp, onMapClick, onViewport });
  cb.current = { onAirport, onFlight, onSpecialOp, onMapClick, onViewport };

  useEffect(() => {
    if (!div.current) return;
    const m = L.map(div.current, { zoomControl: false, worldCopyJump: true, minZoom: 2 }).setView(
      [50, 15],
      5,
    );
    map.current = m;
    canvas.current = L.canvas({ padding: 0.3 });
    L.control.zoom({ position: "topright" }).addTo(m);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "© OpenStreetMap contributors",
      maxZoom: 18,
    }).addTo(m);
    zoneLayer.current = L.layerGroup().addTo(m);
    rangeLayer.current = L.layerGroup().addTo(m);
    dotLayer.current = L.layerGroup().addTo(m);
    opsLayer.current = L.layerGroup().addTo(m);
    boomLayer.current = L.layerGroup().addTo(m);
    hubLayer.current = L.layerGroup().addTo(m);
    flightLayer.current = L.layerGroup().addTo(m);
    routeLayer.current = L.layerGroup().addTo(m);
    labelLayer.current = L.layerGroup().addTo(m);
    const report = () => {
      const b = m.getBounds();
      setZoom(m.getZoom());
      setFrame((n) => n + 1);
      cb.current.onViewport({
        zoom: m.getZoom(),
        bounds: { south: b.getSouth(), west: b.getWest(), north: b.getNorth(), east: b.getEast() },
      });
    };
    m.on("moveend", report);
    m.on("click", () => cb.current.onMapClick?.());
    report();
    const resize = new ResizeObserver(() => m.invalidateSize());
    resize.observe(div.current);
    return () => {
      resize.disconnect();
      m.remove();
      map.current = null;
    };
  }, []);

  const reachable = (a: { lat: number; lon: number }) =>
    !range || distanceNm(range.origin, a) <= range.usable;

  // Range rings: only when the selected aircraft changes.
  useEffect(() => {
    const m = map.current,
      layer = rangeLayer.current;
    if (!m || !layer) return;
    layer.clearLayers();
    if (!range) {
      centered.current = "";
      return;
    }
    if (centered.current !== range.key) {
      m.setView([range.origin.lat, range.origin.lon], 5);
      centered.current = range.key;
    }
    if (range.ferry > range.usable)
      L.geoJSON(rangeRing(range.origin, range.ferry), {
        style: { color: css("--amber"), weight: 1.5, fillOpacity: 0, dashArray: "5 6" },
        interactive: false,
      }).addTo(layer);
    if (range.usable > 0)
      L.geoJSON(rangeRing(range.origin, range.usable), {
        style: { color: css("--radar-range"), weight: 1.5, fillOpacity: 0.03, dashArray: "6 6" },
      })
        .bindTooltip(`Max range · ${range.usable} NM · payload reduced by MTOW`, { sticky: true })
        .addTo(layer);
  }, [range]);

  // Dots: one canvas, rebuilt only when the airport rows or the filters change (not on pan).
  useEffect(() => {
    const layer = dotLayer.current;
    if (!layer || !canvas.current) return;
    layer.clearLayers();
    const primary = css("--primary"),
      amber = css("--amber");
    for (const a of airports) {
      if (!layers.dots && !a.mine) continue; // CR-82: clean map by default; own bases stay visible
      const ok = reachable(a);
      if (rangeOnly && !ok) continue;
      const active = radarImportance(a) > 0;
      L.circleMarker([a.lat, a.lon], {
        renderer: canvas.current,
        radius: (DOT_RADIUS[a.size] ?? 2) + (active ? 0.8 : 0),
        color: a.mine ? amber : primary,
        weight: active ? 1.2 : 0.6,
        fillOpacity: ok ? (active ? 0.85 : 0.3) : 0.08,
        opacity: ok ? (active ? 0.95 : 0.55) : 0.2,
      })
        .bindTooltip(`${a.icao} · ${a.name}`, { direction: "top" })
        .on("click", (e) => {
          L.DomEvent.stopPropagation(e);
          cb.current.onAirport(a.icao);
        })
        .addTo(layer);
    }
    // reachable() depends on range only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [airports, range, rangeOnly, layers.dots]);

  // Tiles and chips: recomputed once per pan/zoom or data change.
  useEffect(() => {
    const m = map.current,
      layer = labelLayer.current;
    if (!m || !layer) return;
    layer.clearLayers();
    const band = radarBand(m.getZoom());
    const bounds = m.getBounds();
    const ranked = airports
      .filter((a) => bounds.contains([a.lat, a.lon]) && (!rangeOnly || reachable(a)))
      .map((a) => ({ a, score: radarImportance(a, a.mine) }))
      .filter(({ a, score }) => a.icao === selectedAirport || (layers.tiles && score > 0));
    // At world zoom only the player's own airports and the 12 busiest hubs get a full tile.
    const topWorld = new Set(
      ranked
        .filter(({ a }) => !a.mine)
        .sort((p, q) => q.score - p.score)
        .slice(0, 12)
        .map(({ a }) => a.icao),
    );
    const isTile = (a: RadarMapAirport, score: number) =>
      a.icao === selectedAirport ||
      a.mine ||
      (band === 0
        ? topWorld.has(a.icao)
        : band === 2
          ? score > 0
          : a.fbo_n > 0 || a.parked > 0 || score >= 5);
    const byKey = new Map(ranked.map((r) => [r.a.icao, r]));
    const placed = placeLabels(
      ranked.map(({ a, score }) => {
        const p = m.latLngToContainerPoint([a.lat, a.lon]);
        const size = isTile(a, score) ? TILE : CHIP;
        return {
          key: a.icao,
          x: p.x,
          y: p.y,
          w: size.w,
          h: size.h,
          priority: (a.icao === selectedAirport ? 1e9 : 0) + score,
        };
      }),
      RADAR_MAX_LABELS,
    );
    for (const p of placed) {
      const { a, score } = byKey.get(p.key)!;
      const dim = !reachable(a);
      const tile = p.w === TILE.w;
      L.marker([a.lat, a.lon], {
        icon: L.divIcon({
          className: "radar-label",
          html: tile ? tileHtml(a, a.icao === selectedAirport, dim, layers.fbo) : chipHtml(a, dim),
          iconSize: [p.w, p.h],
          iconAnchor: [p.x - p.left, p.y - p.top],
        }),
        zIndexOffset: a.icao === selectedAirport ? 2000 : a.mine ? 1000 : Math.min(900, score),
        keyboard: false,
      })
        .on("click", (e) => {
          L.DomEvent.stopPropagation(e);
          cb.current.onAirport(a.icao);
        })
        .addTo(layer);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [airports, frame, layers.tiles, layers.fbo, range, rangeOnly, selectedAirport]);

  // Crisis zones (CR-47/56), from the cached supply-zones query.
  useEffect(() => {
    const layer = zoneLayer.current;
    if (!layer) return;
    layer.clearLayers();
    if (!layers.zones) return;
    const color = css("--destructive");
    for (const z of zones) {
      const ended = z.status === "ENDED";
      const worst = Math.min(z.out, z.in, z.cargo);
      const local = Math.round(z.strength * (1 - worst) * 100);
      L.circle([z.lat, z.lon], {
        radius: z.radius_nm * 1852,
        color,
        weight: 1.2,
        dashArray: "3 5",
        fillColor: color,
        fillOpacity: ended ? 0.03 : 0.07,
        interactive: false,
      }).addTo(layer);
      if (z.core_nm > 0)
        L.circle([z.lat, z.lon], {
          radius: z.core_nm * 1852,
          color,
          weight: 0,
          fillColor: color,
          fillOpacity: ended ? 0.05 : 0.14,
          className: "radar-zone-core",
          interactive: false,
        }).addTo(layer);
      const text = `⚠ ${z.kind}${z.tier ? ` T${z.tier}` : ""}${local > 0 ? ` · demand −${local}%` : ""}${ended ? " · recovering" : ""}`;
      L.marker([z.lat, z.lon], {
        icon: L.divIcon({
          className: "radar-label",
          html: `<div class="rt-zone${ended ? " ended" : ""}">${esc(text)}</div>`,
          iconSize: [190, 20],
          iconAnchor: [95, 10],
        }),
        keyboard: false,
      })
        .bindTooltip(esc(z.title))
        .addTo(layer);
    }
  }, [zones, layers.zones]);

  // CR-65 Airport Special Ops: rebuilt only when the (15 min) list or the layer switch changes.
  useEffect(() => {
    const layer = opsLayer.current;
    if (!layer || !canvas.current) return;
    layer.clearLayers();
    if (!layers.ops) return;
    const amber = css("--amber");
    for (const op of specialOps) {
      const open = (e: L.LeafletEvent) => {
        L.DomEvent.stopPropagation(e);
        cb.current.onSpecialOp?.(op.id);
      };
      const route = `${op.origin_icao} → ${op.dest_icao} · T${op.tier} · ${op.open_shipments} ${op.open_shipments === 1 ? "shipment" : "shipments"}`;
      L.geoJSON(routeArc({ lat: op.origin_lat, lon: op.origin_lon }, { lat: op.dest_lat, lon: op.dest_lon }), {
        style: { color: amber, weight: 1.6, opacity: 0.8, dashArray: "1 6", lineCap: "round" },
        renderer: canvas.current,
        interactive: false,
      } as L.GeoJSONOptions).addTo(layer);
      L.marker([op.origin_lat, op.origin_lon], {
        icon: L.divIcon({ className: "radar-label", html: `<span class="rt-beacon" role="button" aria-label="Special Ops ${esc(route)}"><i></i></span>`, iconSize: [22, 22], iconAnchor: [11, 11] }),
        zIndexOffset: 2500,
        keyboard: false,
      })
        .bindTooltip(`Airport Special Ops · ${esc(route)}`, { direction: "top", offset: [0, -8] })
        .on("click", open)
        .addTo(layer);
      L.marker([op.dest_lat, op.dest_lon], {
        icon: L.divIcon({ className: "radar-label", html: `<span class="rt-ops-dest" role="button" aria-label="Special Ops destination ${esc(op.dest_icao)}"></span>`, iconSize: [14, 14], iconAnchor: [7, 7] }),
        zIndexOffset: 2400,
        keyboard: false,
      })
        .bindTooltip(`Special Ops destination · ${esc(route)}`, { direction: "top", offset: [0, -6] })
        .on("click", open)
        .addTo(layer);
    }
  }, [specialOps, layers.ops]);

  // CR-82 Production Boom: a small cog next to the airport (static DOM markers, CSS rotation only while ACTIVE; reduced motion = still).
  // Data = the shared 10-min airport-booms query; independent of the airport tile/dot layers so a clean map still shows where the traffic is wanted.
  useEffect(() => {
    const layer = boomLayer.current;
    if (!layer) return;
    layer.clearLayers();
    if (!layers.boom) return;
    const now = Date.now();
    for (const b of booms) {
      const st = boomState(b, now);
      if (!st) continue;
      L.marker([b.lat, b.lon], {
        icon: L.divIcon({
          className: "radar-label",
          html: `<span class="rt-boom${st === 1 ? " building" : ""}" role="button" aria-label="Production Boom at ${esc(b.icao)}"><span>${GEAR}</span></span>`,
          iconSize: [22, 22],
          iconAnchor: [-4, 26],
        }),
        zIndexOffset: 2200,
        keyboard: false,
      })
        .bindTooltip(`${esc(b.icao)} · ${esc(boomText(b, boomRate, now))}`, { direction: "top", offset: [4, -10] })
        .on("click", (e) => {
          L.DomEvent.stopPropagation(e);
          cb.current.onAirport(b.icao);
        })
        .addTo(layer);
    }
  }, [booms, boomRate, layers.boom]);

  // CR-96 Hub Connections: a static badge at the hub (left of the airport, so it never covers the boom cog); the player's own route is drawn as an arc.
  useEffect(() => {
    const layer = hubLayer.current;
    if (!layer || !canvas.current) return;
    layer.clearLayers();
    if (!layers.hub || !hubConnections) return;
    for (const c of hubConnections) {
      if (c.status === "COMPLETED") continue;
      const text = `${c.mine ? "Your Hub Connection" : "Hub Connection"} · ${c.hub_icao} → ${c.dest_icao} · ${pctLabel(c.pct)}`;
      if (c.mine)
        L.geoJSON(routeArc({ lat: c.hub_lat, lon: c.hub_lon }, { lat: c.dest_lat, lon: c.dest_lon }), {
          style: { color: css("--primary"), weight: 1.6, opacity: 0.8, dashArray: "6 6", lineCap: "round" },
          renderer: canvas.current,
          interactive: false,
        } as L.GeoJSONOptions).addTo(layer);
      L.marker([c.hub_lat, c.hub_lon], {
        icon: L.divIcon({
          className: "radar-label",
          html: `<span class="rt-hubconn${c.mine ? " mine" : ""}" role="button" aria-label="${esc(text)}">${HUB_CONNECTION_SVG}</span>`,
          iconSize: [22, 22],
          iconAnchor: [26, 26],
        }),
        zIndexOffset: 2100,
        keyboard: false,
      })
        .bindTooltip(esc(text), { direction: "top", offset: [-14, -26] })
        .on("click", (e) => {
          L.DomEvent.stopPropagation(e);
          cb.current.onAirport(c.hub_icao);
        })
        .addTo(layer);
    }
  }, [hubConnections, layers.hub]);

  // Flights: markers rebuilt when the (60 s) list changes; positions moved every 5 s.
  useEffect(() => {
    const layer = flightLayer.current,
      routes = routeLayer.current;
    if (!layer || !routes) return;
    layer.clearLayers();
    routes.clearLayers();
    if (!layers.flights) return;
    const primary = css("--primary"),
      amber = css("--amber");
    const planned = focusedFlight ? routeWaypointsSchema.safeParse(focusedRoute) : null;
    const tracked: { f: LiveRadarFlight; marker: L.Marker }[] = [];
    for (const f of flights) {
      if (!(f.id === focusedFlight && planned?.success))
        L.geoJSON(
          routeArc(
            { lat: f.origin_lat, lon: f.origin_lon },
            { lat: f.destination_lat, lon: f.destination_lon },
          ),
          {
            style: {
              color: f.is_own ? primary : amber,
              weight: f.id === focusedFlight ? 2.5 : 1.2,
              opacity: f.is_own || f.id === focusedFlight ? 0.75 : 0.35,
              dashArray: "4 6",
            },
            interactive: false,
          },
        ).addTo(layer);
      const p = liveRadarPosition(f, Date.now());
      if (!p) continue;
      const marker = L.marker([p.lat, p.lon], {
        icon: L.divIcon({
          className: `radar-plane${f.is_own ? " radar-plane-own" : ""}${f.status === "DISPATCHED" ? " radar-plane-dispatched" : ""}${f.id === focusedFlight ? " radar-plane-focused" : ""}`,
          html: `<span style="display:block;transform:rotate(${p.heading - 90}deg)">✈</span>`,
          iconSize: [24, 24],
          iconAnchor: [12, 12],
        }),
        zIndexOffset: 3000,
      }).on("click", (e) => {
        L.DomEvent.stopPropagation(e);
        cb.current.onFlight(f);
      });
      const full = `${f.is_own ? "YOUR FLIGHT · " : ""}${f.airline_name} · ${f.flight_number} · ${f.registration} · ${f.origin_icao} → ${f.destination_icao} · ${f.status}`;
      if (f.is_own || f.id === focusedFlight || closeZoom)
        marker.bindTooltip(esc(flightLabel(f)), {
          permanent: true,
          direction: "right",
          offset: [10, 0],
          className: `radar-callsign${f.is_own ? " own" : ""}`,
        });
      else marker.bindTooltip(esc(full));
      marker.addTo(layer);
      tracked.push({ f, marker });
    }
    const tick = () => {
      routes.clearLayers();
      for (const { f, marker } of tracked) {
        const p = liveRadarPosition(f, Date.now());
        if (!p) continue;
        marker.setLatLng([p.lat, p.lon]);
        const span = marker.getElement()?.querySelector<HTMLElement>("span");
        if (span) span.style.transform = `rotate(${p.heading - 90}deg)`;
        if (f.id === focusedFlight && planned?.success)
          drawRoute(routes, planned.data, f.status === "EN_ROUTE" ? p : null);
      }
    };
    tick();
    const timer = setInterval(tick, FLIGHT_TICK_MS);
    return () => clearInterval(timer);
  }, [flights, layers.flights, focusedFlight, focusedRoute, closeZoom]);

  // Pan to the focused flight once.
  useEffect(() => {
    const f = flights.find((x) => x.id === focusedFlight);
    if (!f || !map.current) return;
    const p = liveRadarPosition(f, Date.now());
    if (p) map.current.panTo([p.lat, p.lon]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusedFlight]);

  return (
    // CR-94: isolate keeps the map cards (z-1000) inside the map, below dialogs, menus and tooltips (z-50)
    <div className="relative isolate">
      <div
        ref={div}
        aria-label="SmoothSky operational radar map"
        className="h-[600px] w-full min-w-0 md:h-[680px]"
      />
      {overlay}
    </div>
  );
}
