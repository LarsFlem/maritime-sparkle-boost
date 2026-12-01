import { useEffect, useMemo } from "react";
import { MapContainer, GeoJSON, Polyline, Rectangle, Marker, CircleMarker, Tooltip as LeafletTooltip, useMap } from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import type { FeatureCollection } from "geojson";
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
  /** Name of the sea, in the page language */
  seaLabel: string;
}

// North Sea sector — fictional Sector 7G near Norway
const CENTER: [number, number] = [58.7, 2.3];
// Keep panning inside the area the coastline covers.
const BOUNDS = L.latLngBounds([53.5, -7], [63.5, 13]);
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
const GRID_LAT = Array.from({ length: 11 }, (_, i) => 53 + i);
const GRID_LNG = Array.from({ length: 11 }, (_, i) => -8 + i * 2);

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

const FlyToSelected = ({ turbine }: { turbine: MapTurbine | undefined }) => {
  const map = useMap();
  useEffect(() => {
    if (turbine) map.flyTo([turbine.lat, turbine.lng], 7, { duration: 1.2 });
  }, [turbine, map]);
  return null;
};

const OceanMap = ({ turbines, selectedId, onSelect, getStatusColor, seaLabel }: OceanMapProps) => {
  const selected = useMemo(
    () => turbines.find((t) => t.id === selectedId),
    [turbines, selectedId]
  );

  return (
    <div className="relative w-full h-72 rounded-md overflow-hidden border border-border/40 hmi-map">
      <MapContainer
        center={CENTER}
        zoom={6}
        minZoom={5}
        maxZoom={8}
        maxBounds={BOUNDS}
        maxBoundsViscosity={0.9}
        scrollWheelZoom={false}
        zoomControl={false}
        style={{ width: "100%", height: "100%" }}
      >
        {/* Graticule, one degree of latitude and two of longitude */}
        {GRID_LAT.map((lat) => (
          <Polyline key={`lat${lat}`} positions={[[lat, -9], [lat, 15]]} interactive={false}
            pathOptions={{ color: "hsl(195, 70%, 45%)", weight: 0.6, opacity: 0.18 }} />
        ))}
        {GRID_LNG.map((lng) => (
          <Polyline key={`lng${lng}`} positions={[[52.5, lng], [64.5, lng]]} interactive={false}
            pathOptions={{ color: "hsl(195, 70%, 45%)", weight: 0.6, opacity: 0.18 }} />
        ))}
        <GeoJSON
          data={LAND}
          interactive={false}
          attribution="Natural Earth"
          style={{ color: "hsl(190, 45%, 42%)", weight: 0.8, opacity: 0.7, fillColor: "hsl(213, 22%, 15%)", fillOpacity: 1 }}
        />
        <Marker position={[58.2, 0.7]} icon={seaIcon(seaLabel)} interactive={false} />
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
        <FlyToSelected turbine={selected} />
      </MapContainer>
      {/* Coordinate overlay */}
      <div className="pointer-events-none absolute bottom-2 left-2 font-mono text-[9px] uppercase tracking-[0.18em] text-muted-foreground bg-background/60 px-2 py-1 rounded border border-border/40">
        N {CENTER[0].toFixed(2)}° · E {CENTER[1].toFixed(2)}° · Sector 7G
      </div>
    </div>
  );
};

export default OceanMap;
