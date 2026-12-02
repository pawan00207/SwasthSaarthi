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

function RouteOverlays({ coords, onAuthOrLoadFailure }) {
  const map = useMap();
  const status = useApiLoadingStatus();
  const polyRef = useRef(null);

  useEffect(() => {
    if (status === APILoadingStatus.AUTH_FAILURE || status === APILoadingStatus.FAILED) {
      triggerGoogleMapsQuotaBanner();
      if (typeof onAuthOrLoadFailure === "function") onAuthOrLoadFailure();
    }
  }, [status, onAuthOrLoadFailure]);

  useEffect(() => {
    if (!map || typeof window === "undefined" || !window.google?.maps) return undefined;

    if (polyRef.current) {
      polyRef.current.setMap(null);
      polyRef.current = null;
    }

    const path = coords.map(([lat, lng]) => ({ lat: Number(lat), lng: Number(lng) }));
    const poly = new window.google.maps.Polyline({
      path,
      strokeColor: "#115e59",
      strokeOpacity: 0.9,
      strokeWeight: 5,
      map,
    });
    polyRef.current = poly;

    const bounds = new window.google.maps.LatLngBounds();
    path.forEach((pt) => bounds.extend(pt));
    if (path.length >= 2) {
      map.fitBounds(bounds, 32);
    }

    return () => {
      if (polyRef.current) {
        polyRef.current.setMap(null);
        polyRef.current = null;
      }
    };
  }, [map, coords]);

  const origin = coords[0];
  const dest = coords[coords.length - 1];

  return (
    <>
      {origin && (
        <AdvancedMarker position={{ lat: Number(origin[0]), lng: Number(origin[1]) }} title="Origin">
          <Pin background="#0369a1" borderColor="#ffffff" glyphColor="#ffffff" />
        </AdvancedMarker>
      )}
      {dest && (
        <AdvancedMarker position={{ lat: Number(dest[0]), lng: Number(dest[1]) }} title="Destination">
          <Pin background="#0f766e" borderColor="#ffffff" glyphColor="#ffffff" />
        </AdvancedMarker>
      )}
    </>
  );
}

export default function GoogleRouteMap({ apiKey, coords, onFallbackToLeaflet }) {
  const origin = coords[0] || [28.6129, 77.2295];

  return (
    <div className="space-y-1">
      <div
        className="relative z-0 isolate h-[420px] w-full overflow-hidden rounded border"
        aria-label="Google Maps accessible hospital route"
      >
        <APIProvider
          apiKey={apiKey}
          language="en"
          region="IN"
          internalUsageAttributionIds={["gmp_mcp_codeassist_v1_aistudio"]}
        >
          <GoogleMap
            mapId="DEMO_MAP_ID"
            defaultCenter={{ lat: Number(origin[0]), lng: Number(origin[1]) }}
            defaultZoom={12}
            gestureHandling="greedy"
            internalUsageAttributionIds={["gmp_mcp_codeassist_v1_aistudio"]}
            style={{ width: "100%", height: "100%" }}
          >
            <RouteOverlays coords={coords} onAuthOrLoadFailure={onFallbackToLeaflet} />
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
