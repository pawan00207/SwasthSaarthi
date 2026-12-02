"use client";

import { useEffect, useRef } from "react";
import {
  AdvancedMarker,
  APIProvider,
  APILoadingStatus,
  Map as GoogleMap,
  Pin,
  useApiLoadingStatus,
  useMap,
} from "@vis.gl/react-google-maps";
import { triggerGoogleMapsQuotaBanner } from "./GoogleMapsQuotaBanner";

const ALT_COLORS = ["#0f766e", "#2563eb", "#64748b"];

function MapOverlays({
  patientLocation,
  responderLocation,
  hospitalLocation,
  alternatives = [],
  responderPath = [],
  selectedAltIndex = 0,
  onSelectAlt = null,
  onAuthOrLoadFailure = null,
}) {
  const map = useMap();
  const status = useApiLoadingStatus();
  const polylinesRef = useRef([]);

  useEffect(() => {
    if (status === APILoadingStatus.AUTH_FAILURE || status === APILoadingStatus.FAILED) {
      triggerGoogleMapsQuotaBanner();
      if (typeof onAuthOrLoadFailure === "function") onAuthOrLoadFailure();
    }
  }, [status, onAuthOrLoadFailure]);

  useEffect(() => {
    if (!map || typeof window === "undefined" || !window.google?.maps) return undefined;

    polylinesRef.current.forEach((p) => p.setMap(null));
    polylinesRef.current = [];

    const bounds = new window.google.maps.LatLngBounds();
    let hasBounds = false;

    const addPointToBounds = (lat, lng) => {
      if (Number.isFinite(Number(lat)) && Number.isFinite(Number(lng))) {
        bounds.extend({ lat: Number(lat), lng: Number(lng) });
        hasBounds = true;
      }
    };

    const orderedAlts = (alternatives || [])
      .map((alt, idx) => ({ alt, idx }))
      .sort((a, b) => (a.idx === selectedAltIndex ? 1 : b.idx === selectedAltIndex ? -1 : 0));

    for (const { alt, idx } of orderedAlts) {
      const coords = Array.isArray(alt?.coordinates) ? alt.coordinates : [];
      if (coords.length < 2) continue;
      const isSelected = idx === selectedAltIndex;
      const path = coords.map(([lat, lng]) => {
        addPointToBounds(lat, lng);
        return { lat: Number(lat), lng: Number(lng) };
      });
      const poly = new window.google.maps.Polyline({
        path,
        strokeColor: isSelected ? ALT_COLORS[0] : ALT_COLORS[(idx % 2) + 1],
        strokeOpacity: isSelected ? 0.92 : 0.55,
        strokeWeight: isSelected ? 6 : 4,
        map,
      });
      if (typeof onSelectAlt === "function") {
        poly.addListener("click", () => onSelectAlt(idx));
      }
      polylinesRef.current.push(poly);
    }

    if (Array.isArray(responderPath) && responderPath.length >= 2) {
      const path = responderPath.map(([lat, lng]) => {
        addPointToBounds(lat, lng);
        return { lat: Number(lat), lng: Number(lng) };
      });
      const respPoly = new window.google.maps.Polyline({
        path,
        strokeColor: "#dc2626",
        strokeOpacity: 0.9,
        strokeWeight: 4,
        map,
      });
      polylinesRef.current.push(respPoly);
    }

    if (patientLocation?.lat != null && patientLocation?.lng != null) {
      addPointToBounds(patientLocation.lat, patientLocation.lng);
    }
    if (responderLocation?.lat != null && responderLocation?.lng != null) {
      addPointToBounds(responderLocation.lat, responderLocation.lng);
    }
    if (hospitalLocation?.lat != null && hospitalLocation?.lng != null) {
      addPointToBounds(hospitalLocation.lat, hospitalLocation.lng);
    }

    if (hasBounds) {
      map.fitBounds(bounds, 28);
    }

    return () => {
      polylinesRef.current.forEach((p) => p.setMap(null));
      polylinesRef.current = [];
    };
  }, [map, patientLocation, responderLocation, hospitalLocation, alternatives, responderPath, selectedAltIndex, onSelectAlt]);

  return (
    <>
      {patientLocation?.lat != null && patientLocation?.lng != null && (
        <AdvancedMarker
          position={{ lat: Number(patientLocation.lat), lng: Number(patientLocation.lng) }}
          title={patientLocation.label || "Patient Live Location"}
        >
          <Pin background="#0369a1" borderColor="#ffffff" glyphColor="#ffffff" />
        </AdvancedMarker>
      )}
      {responderLocation?.lat != null && responderLocation?.lng != null && (
        <AdvancedMarker
          position={{ lat: Number(responderLocation.lat), lng: Number(responderLocation.lng) }}
          title={responderLocation.label || "Responder Live Location"}
        >
          <Pin background="#b91c1c" borderColor="#ffffff" glyphColor="#ffffff" />
        </AdvancedMarker>
      )}
      {hospitalLocation?.lat != null && hospitalLocation?.lng != null && (
        <AdvancedMarker
          position={{ lat: Number(hospitalLocation.lat), lng: Number(hospitalLocation.lng) }}
          title={hospitalLocation.name || "Target Hospital"}
        >
          <Pin background="#0f766e" borderColor="#ffffff" glyphColor="#ffffff" />
        </AdvancedMarker>
      )}
    </>
  );
}

export default function GoogleSosLiveMap({
  apiKey,
  patientLocation = null,
  responderLocation = null,
  hospitalLocation = null,
  alternatives = [],
  responderPath = [],
  selectedAltIndex = 0,
  onSelectAlt = null,
  onFallbackToLeaflet = null,
  heightClass = "h-64",
}) {
  const defaultCenter =
    patientLocation?.lat != null && patientLocation?.lng != null
      ? { lat: Number(patientLocation.lat), lng: Number(patientLocation.lng) }
      : hospitalLocation?.lat != null && hospitalLocation?.lng != null
        ? { lat: Number(hospitalLocation.lat), lng: Number(hospitalLocation.lng) }
        : { lat: 28.6139, lng: 77.209 };

  return (
    <div className="space-y-1">
      <div
        className={`relative z-0 isolate overflow-hidden w-full ${heightClass} rounded-lg border border-slate-300 bg-slate-100`}
        aria-label="Live Google Maps SOS tracking and hospital route map"
      >
        <APIProvider
          apiKey={apiKey}
          language="en"
          region="IN"
          internalUsageAttributionIds={["gmp_mcp_codeassist_v1_aistudio"]}
        >
          <GoogleMap
            mapId="DEMO_MAP_ID"
            defaultCenter={defaultCenter}
            defaultZoom={13}
            gestureHandling="greedy"
            internalUsageAttributionIds={["gmp_mcp_codeassist_v1_aistudio"]}
            style={{ width: "100%", height: "100%" }}
          >
            <MapOverlays
              patientLocation={patientLocation}
              responderLocation={responderLocation}
              hospitalLocation={hospitalLocation}
              alternatives={alternatives}
              responderPath={responderPath}
              selectedAltIndex={selectedAltIndex}
              onSelectAlt={onSelectAlt}
              onAuthOrLoadFailure={onFallbackToLeaflet}
            />
          </GoogleMap>
        </APIProvider>
      </div>
      <p className="text-[11px] text-slate-500">
        Map powered by Google Maps Platform · Subject to{" "}
        <a
          href="https://maps.google.com/help/terms_maps/?utm_campaign=gmp_mcp_codeassist_v1_aistudio"
          target="_blank"
          rel="noopener noreferrer"
          className="underline"
        >
          Google Maps Terms
        </a>
      </p>
    </div>
  );
}
