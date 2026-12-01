import { useEffect, useRef, useState } from "react";
import {
  MapContainer, GeoJSON, Polyline, Rectangle, Marker, CircleMarker, ZoomControl,
  Tooltip as LeafletTooltip, useMap, useMapEvents,
} from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import type { FeatureCollection } from "geojson";
import { Maximize2 } from "lucide-react";
// Coastline: Natural Earth 1:10m land (public domain), cut to the North Sea and
// simplified. Drawn locally, so the map needs no tile server, no API key and
// sends nothing about the visitor anywhere.
import landData from "./northSeaLand.json";

const LAND = landData as unknown as FeatureCollection;

interface MapTurbine {
  id: string;
  name: string;
  status: "operational" | "warning" | "offline";
  energyOutput: number;
  // geo position
  lat: number;
  lng: number;
}

interface OceanMapProps {
  turbines: MapTurbine[];
  selectedId?: string | null;
  onSelect: (id: string) => void;
  getStatusColor: (status: MapTurbine["status"]) => string;
  /** Texts in the page language */
  labels: { sea: string; zoomIn: string; zoomOut: string; overview: string };
}

// North Sea sector — fictional Sector 7G near Norway
const CENTER: [number, number] = [58.7, 2.3];
// The map stays on the wind farm: it zooms (buttons, double click, pinch) but
// cannot be dragged away. Zoomed right out it still lies inside the coastline data.
const BOUNDS = L.latLngBounds([51.5, -13], [65.5, 17.5]);
const SECTOR: [[number, number], [number, number]] = [[58.38, 1.62], [59.27, 2.98]];
// Export cable from the farm's substation to shore at Kårstø (fictional route)
const CABLE: [number, number][] = [[58.82, 2.35], [59.05, 3.6], [59.2, 4.7], [59.27, 5.52]];
const PLACES: { name: string; at: [number, number] }[] = [
  { name: "Bergen", at: [60.39, 5.32] },
  { name: "Stavanger", at: [58.97, 5.73] },
  { name: "Kårstø", at: [59.27, 5.52] },
  { name: "Kristiansand", at: [58.15, 8.0] },
  { name: "Aberdeen", at: [57.15, -2.09] },
  { name: "Lerwick", at: [60.155, -1.145] },
  { name: "Esbjerg", at: [55.47, 8.45] },
];
const GRID_LAT = Array.from({ length: 16 }, (_, i) => 51 + i);
const GRID_LNG = Array.from({ length: 17 }, (_, i) => -14 + i * 2);

const placeIcon = (name: string) => L.divIcon({
  className: "",
  iconSize: [0, 0],
  html: `<div class="hmi-map-place"><span></span>${name}</div>`,
});
const seaIcon = (name: string) => L.divIcon({
  className: "",
  iconSize: [0, 0],
  html: `<div class="hmi-map-sea">${name}</div>`,
});

/**
 * Flies to a turbine once, when it is selected. The dashboard refreshes the
 * turbine data several times a second, so this must follow the selected id —
 * not the turbine object, which is new on every refresh and would restart the
 * flight each time and fight the zoom buttons.
 */
const FlyToSelected = ({ selectedId, turbines }: { selectedId?: string | null; turbines: MapTurbine[] }) => {
  const map = useMap();
  const turbinesRef = useRef(turbines);
  turbinesRef.current = turbines;
  useEffect(() => {
    const t = turbinesRef.current.find((x) => x.id === selectedId);
    if (t) map.flyTo([t.lat, t.lng], Math.max(map.getZoom(), 7), { duration: 0.9 });
  }, [selectedId, map]);
  return null;
};

/** Hands the map instance to the overlay buttons. */
const MapHandle = ({ onReady }: { onReady: (m: L.Map) => void }) => {
  const map = useMap();
  useEffect(() => onReady(map), [map, onReady]);
  return null;
};

/** Keeps the coordinate readout on the real map centre. */
const CentreReadout = ({ onMove }: { onMove: (c: L.LatLng) => void }) => {
  useMapEvents({ moveend: (e) => onMove(e.target.getCenter()) });
  return null;
};

const OceanMap = ({ turbines, selectedId, onSelect, getStatusColor, labels }: OceanMapProps) => {
  const [map, setMap] = useState<L.Map | null>(null);
  const [centre, setCentre] = useState<{ lat: number; lng: number }>({ lat: CENTER[0], lng: CENTER[1] });

  return (
    <div className="relative w-full h-72 rounded-md overflow-hidden border border-border/40 hmi-map">
      <MapContainer
        center={CENTER}
        zoom={6}
        minZoom={5}
        maxZoom={8}
        maxBounds={BOUNDS}
        maxBoundsViscosity={1}
        dragging={false}
        keyboard={false}
        boxZoom={false}
        doubleClickZoom="center"
        touchZoom="center"
        scrollWheelZoom={false}
        zoomControl={false}
        style={{ width: "100%", height: "100%" }}
      >
        <ZoomControl position="topright" zoomInTitle={labels.zoomIn} zoomOutTitle={labels.zoomOut} />
        <CentreReadout onMove={(c) => setCentre({ lat: c.lat, lng: c.lng })} />
        <MapHandle onReady={setMap} />
        {/* Graticule, one degree of latitude and two of longitude */}
        {GRID_LAT.map((lat) => (
          <Polyline key={`lat${lat}`} positions={[[lat, -15], [lat, 19]]} interactive={false}
            pathOptions={{ color: "hsl(195, 70%, 45%)", weight: 0.6, opacity: 0.18 }} />
        ))}
        {GRID_LNG.map((lng) => (
          <Polyline key={`lng${lng}`} positions={[[50.5, lng], [66.5, lng]]} interactive={false}
            pathOptions={{ color: "hsl(195, 70%, 45%)", weight: 0.6, opacity: 0.18 }} />
        ))}
        <GeoJSON
          data={LAND}
          interactive={false}
          attribution="Natural Earth"
          style={{ color: "hsl(190, 45%, 42%)", weight: 0.8, opacity: 0.7, fillColor: "hsl(213, 22%, 15%)", fillOpacity: 1 }}
        />
        <Marker position={[58.2, 0.7]} icon={seaIcon(labels.sea)} interactive={false} />
        {PLACES.map((p) => <Marker key={p.name} position={p.at} icon={placeIcon(p.name)} interactive={false} />)}
        {/* Sector boundary and export cable */}
        <Rectangle bounds={SECTOR} interactive={false}
          pathOptions={{ color: "hsl(195, 90%, 60%)", weight: 1, opacity: 0.55, dashArray: "4 4", fill: true, fillOpacity: 0.04 }} />
        <Polyline positions={CABLE} interactive={false}
          pathOptions={{ color: "hsl(45, 90%, 60%)", weight: 1.2, opacity: 0.6, dashArray: "6 5" }} />
        {turbines.map((t) => {
          const color = getStatusColor(t.status);
          const isSelected = t.id === selectedId;
          const radius = isSelected ? 11 : 8;
          return (
            <CircleMarker
              key={t.id}
              center={[t.lat, t.lng]}
              radius={radius}
              pathOptions={{
                color,
                fillColor: color,
                fillOpacity: isSelected ? 0.85 : 0.55,
                weight: isSelected ? 2.5 : 1.5,
              }}
              eventHandlers={{ click: () => onSelect(t.id) }}
            >
              <LeafletTooltip
                direction="top"
                offset={[0, -8]}
                opacity={1}
                className="hmi-leaflet-tooltip"
              >
                <span className="font-mono text-[10px] uppercase tracking-wider">
                  {t.id} · {t.name}
                  <br />
                  {t.energyOutput.toFixed(1)} MW
                </span>
              </LeafletTooltip>
            </CircleMarker>
          );
        })}
        <FlyToSelected selectedId={selectedId} turbines={turbines} />
      </MapContainer>
      {/* Back to the whole farm */}
      <button
        type="button"
        onClick={() => map?.flyTo(CENTER, 6, { duration: 0.9 })}
        title={labels.overview}
        aria-label={labels.overview}
        className="absolute right-[10px] top-[78px] z-[1000] flex h-[30px] w-[30px] items-center justify-center rounded-[4px] border border-border bg-card/85 text-foreground hover:bg-primary/20"
      >
        <Maximize2 className="h-3.5 w-3.5" />
      </button>
      {/* Coordinate overlay */}
      <div className="pointer-events-none absolute bottom-2 left-2 z-[1000] font-mono text-[9px] uppercase tracking-[0.18em] text-muted-foreground bg-background/60 px-2 py-1 rounded border border-border/40">
        N {centre.lat.toFixed(2)}° · E {centre.lng.toFixed(2)}° · Sector 7G
      </div>
    </div>
  );
};

export default OceanMap;
