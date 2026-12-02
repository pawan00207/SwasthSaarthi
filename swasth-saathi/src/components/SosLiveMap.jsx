"use client";

import { useEffect, useRef, useState } from "react";
import L from "leaflet";
import GoogleSosLiveMap from "./GoogleSosLiveMap";

const ALT_COLORS = ["#0f766e", "#2563eb", "#64748b"];

function createPinIcon(label, bgHex, borderHex = "#ffffff") {
  return L.divIcon({
    className: "swasth-sos-pin",
    html: `<div style="display:flex;align-items:center;justify-content:center;padding:3px 8px;border-radius:9999px;background:${bgHex};color:#ffffff;font-size:11px;font-weight:700;border:2px solid ${borderHex};box-shadow:0 2px 6px rgba(15,23,42,0.35);white-space:nowrap;">${label}</div>`,
    iconSize: [88, 26],
    iconAnchor: [44, 13],
  });
}

export default function SosLiveMap({
  patientLocation = null,
  responderLocation = null,
  hospitalLocation = null,
  alternatives = [],
  responderPath = [],
  selectedAltIndex = 0,
  onSelectAlt = null,
  heightClass = "h-64",
}) {
  const clientGoogleMapsKey =
    (typeof process !== "undefined" && process.env?.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY) ||
    (typeof globalThis !== "undefined" && globalThis.GOOGLE_MAPS_API_KEY) ||
    "";
  const [forceLeaflet, setForceLeaflet] = useState(false);
  const useGoogleMap = Boolean(clientGoogleMapsKey) && !forceLeaflet;

  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const layerGroupRef = useRef(null);

  useEffect(() => {
    if (useGoogleMap || !containerRef.current || mapRef.current) return;
    const center = patientLocation?.lat != null && patientLocation?.lng != null
      ? [Number(patientLocation.lat), Number(patientLocation.lng)]
      : hospitalLocation?.lat != null && hospitalLocation?.lng != null
        ? [Number(hospitalLocation.lat), Number(hospitalLocation.lng)]
        : [28.6139, 77.209];

    const map = L.map(containerRef.current, { zoomControl: true }).setView(center, 13);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors",
    }).addTo(map);
    const layerGroup = L.layerGroup().addTo(map);

    mapRef.current = map;
    layerGroupRef.current = layerGroup;

    return () => {
      map.remove();
      mapRef.current = null;
      layerGroupRef.current = null;
    };
  }, [useGoogleMap]);

  useEffect(() => {
    if (useGoogleMap) return;
    const map = mapRef.current;
    const layerGroup = layerGroupRef.current;
    if (!map || !layerGroup) return;

    layerGroup.clearLayers();
    const boundsPoints = [];

    // Draw alternative routes to chosen hospital (unselected first, active last on top)
    const orderedAlts = (alternatives || [])
      .map((alt, idx) => ({ alt, idx }))
      .sort((a, b) => (a.idx === selectedAltIndex ? 1 : b.idx === selectedAltIndex ? -1 : 0));

    for (const { alt, idx } of orderedAlts) {
      const coords = Array.isArray(alt?.coordinates) ? alt.coordinates : [];
      if (coords.length < 2) continue;
      const isSelected = idx === selectedAltIndex;
      const color = isSelected ? ALT_COLORS[0] : ALT_COLORS[(idx % 2) + 1];
      const polyline = L.polyline(coords, {
        color,
        weight: isSelected ? 6 : 4,
        opacity: isSelected ? 0.92 : 0.55,
        dashArray: isSelected ? undefined : "6, 6",
      }).addTo(layerGroup);

      const delayLabel = alt.trafficDelayMinutes != null
        ? alt.trafficDelayMinutes > 0
          ? ` (+${alt.trafficDelayMinutes} min traffic)`
          : " (clear traffic)"
        : " (no live traffic)";
      polyline.bindPopup(
        `Route ${idx + 1}: ${alt.etaMinutes ?? "?"} min · ${alt.distanceKm ?? "?"} km${delayLabel}`,
      );
      if (typeof onSelectAlt === "function") {
        polyline.on("click", () => onSelectAlt(idx));
      }
      coords.forEach((pt) => boundsPoints.push(pt));
    }

    // Draw responder -> patient corridor if available
    if (Array.isArray(responderPath) && responderPath.length >= 2) {
      L.polyline(responderPath, {
        color: "#dc2626",
        weight: 4,
        dashArray: "8, 6",
        opacity: 0.9,
      }).addTo(layerGroup);
      responderPath.forEach((pt) => boundsPoints.push(pt));
    }

    if (patientLocation?.lat != null && patientLocation?.lng != null) {
      const pt = [Number(patientLocation.lat), Number(patientLocation.lng)];
      L.marker(pt, { icon: createPinIcon("Patient", "#0369a1") })
        .addTo(layerGroup)
        .bindPopup(patientLocation.label || "Patient Live Location");
      boundsPoints.push(pt);
    }

    if (responderLocation?.lat != null && responderLocation?.lng != null) {
      const pt = [Number(responderLocation.lat), Number(responderLocation.lng)];
      L.marker(pt, { icon: createPinIcon("Responder", "#b91c1c") })
        .addTo(layerGroup)
        .bindPopup(responderLocation.label || "Telegram Responder Live Location");
      boundsPoints.push(pt);
    }

    if (hospitalLocation?.lat != null && hospitalLocation?.lng != null) {
      const pt = [Number(hospitalLocation.lat), Number(hospitalLocation.lng)];
      L.marker(pt, { icon: createPinIcon("Hospital", "#0f766e") })
        .addTo(layerGroup)
        .bindPopup(hospitalLocation.name || "Target Hospital");
      boundsPoints.push(pt);
    }

    if (boundsPoints.length === 1) {
      map.setView(boundsPoints[0], 14);
    } else if (boundsPoints.length >= 2) {
      map.fitBounds(L.latLngBounds(boundsPoints), { padding: [28, 28], maxZoom: 15 });
    }
  }, [useGoogleMap, patientLocation, responderLocation, hospitalLocation, alternatives, responderPath, selectedAltIndex, onSelectAlt]);

  if (useGoogleMap) {
    return (
      <GoogleSosLiveMap
        apiKey={clientGoogleMapsKey}
        patientLocation={patientLocation}
        responderLocation={responderLocation}
        hospitalLocation={hospitalLocation}
        alternatives={alternatives}
        responderPath={responderPath}
        selectedAltIndex={selectedAltIndex}
        onSelectAlt={onSelectAlt}
        onFallbackToLeaflet={() => setForceLeaflet(true)}
        heightClass={heightClass}
      />
    );
  }

  return (
    <div
      ref={containerRef}
      className={`relative z-0 isolate overflow-hidden w-full ${heightClass} rounded-lg border border-slate-300 bg-slate-100`}
      aria-label="Live SOS tracking and hospital route map"
    />
  );
}
