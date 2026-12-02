"use client";

import { useEffect, useState } from "react";
import L from "leaflet";
import GoogleRouteMap from "../../components/GoogleRouteMap";

function createRoutePin(label, bgHex) {
  return L.divIcon({
    className: "swasth-route-pin",
    html: `<div style="display:flex;align-items:center;justify-content:center;padding:3px 8px;border-radius:9999px;background:${bgHex};color:#ffffff;font-size:11px;font-weight:700;border:2px solid #ffffff;box-shadow:0 2px 6px rgba(15,23,42,0.35);white-space:nowrap;">${label}</div>`,
    iconSize: [84, 26],
    iconAnchor: [42, 13],
  });
}

export default function RouteMap({ route }) {
  const clientGoogleMapsKey =
    (typeof process !== "undefined" && process.env?.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY) ||
    (typeof globalThis !== "undefined" && globalThis.GOOGLE_MAPS_API_KEY) ||
    "";
  const [forceLeaflet, setForceLeaflet] = useState(false);
  const useGoogleMap = Boolean(clientGoogleMapsKey) && !forceLeaflet;

  const coords = route?.coordinates?.length
    ? route.coordinates
    : [
        [28.6129, 77.2295],
        [28.5672, 77.21],
      ];

  useEffect(() => {
    if (useGoogleMap) return undefined;
    const container = document.getElementById("healthx-route-map");
    if (!container) return undefined;
    const map = L.map(container).setView([28.575, 77.21], 12);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors",
    }).addTo(map);
    L.polyline(coords, { color: "#115e59", weight: 5 }).addTo(map);
    L.marker(coords[0], { icon: createRoutePin("Origin", "#0369a1") }).addTo(map).bindPopup("Origin");
    L.marker(coords[coords.length - 1], { icon: createRoutePin("Hospital", "#0f766e") }).addTo(map).bindPopup("Destination");
    map.fitBounds(L.latLngBounds(coords));
    return () => map.remove();
  }, [useGoogleMap, coords]);

  if (useGoogleMap) {
    return (
      <GoogleRouteMap
        apiKey={clientGoogleMapsKey}
        coords={coords}
        onFallbackToLeaflet={() => setForceLeaflet(true)}
      />
    );
  }

  return (
    <div
      id="healthx-route-map"
      className="relative z-0 isolate h-[420px] overflow-hidden rounded border"
      aria-label="Map showing the planned route"
    />
  );
}

