"use client";

import { useCallback, useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { MapPin, Radio, Wifi } from "lucide-react";
import { ensureSupabaseBrowser } from "../lib/supabase/browser";
import { useRealtimeRefresh } from "../lib/useRealtimeRefresh";
import {
  buildSupabasePostgresFilters,
  formatRelativeTrackerAge,
  reconcileLiveTrackingDelta,
} from "../lib/live-location-map";

const SosLiveMap = dynamic(() => import("./SosLiveMap"), {
  ssr: false,
  loading: () => (
    <div className="h-80 animate-pulse rounded-lg bg-slate-200 p-4 text-xs text-slate-600" role="status">
      Loading live tracking map...
    </div>
  ),
});

export default function LiveLocationMap({
  trackingToken = "",
  eventId = "",
  trackingData = null,
  onTrackingDataChange = null,
  onConnectionChange = null,
  selectedAltIdx = 0,
  onSelectAlt = null,
  heightClass = "h-80",
  nowMs = null,
}) {
  const [internalData, setInternalData] = useState(trackingData);
  const [supabaseDbLive, setSupabaseDbLive] = useState(false);
  const [lastEventType, setLastEventType] = useState("");
  const [localNowMs, setLocalNowMs] = useState(null);

  useEffect(() => {
    setInternalData(trackingData);
  }, [trackingData]);

  useEffect(() => {
    if (nowMs != null) return undefined;
    setLocalNowMs(Date.now());
    const timer = setInterval(() => setLocalNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [nowMs]);

  const effectiveNowMs = nowMs != null ? nowMs : localNowMs;
  const activeData = trackingData || internalData;

  const applyDelta = useCallback(
    (evt) => {
      if (!evt?.event) return;
      setLastEventType(evt.event);
      setInternalData((curr) => reconcileLiveTrackingDelta(curr, evt));
      if (typeof onTrackingDataChange === "function") {
        onTrackingDataChange((curr) => reconcileLiveTrackingDelta(curr, evt));
      }
    },
    [onTrackingDataChange],
  );

  const refreshFromServer = useCallback(async () => {
    if (!trackingToken) return;
    const res = await fetch(`/api/sos/track/${encodeURIComponent(trackingToken)}`, { cache: "no-store" });
    if (!res.ok) return;
    const payload = await res.json();
    if (payload?.eventId) {
      setInternalData(payload);
      if (typeof onTrackingDataChange === "function") {
        onTrackingDataChange(payload);
      }
    }
  }, [onTrackingDataChange, trackingToken]);

  useEffect(() => {
    if (!trackingData && trackingToken) {
      refreshFromServer().catch(() => {});
    }
  }, [trackingData, trackingToken, refreshFromServer]);

  const effectiveEventId = activeData?.eventId || eventId || "";

  const realtimeBroadcastConnected = useRealtimeRefresh(
    effectiveEventId
      ? [
          { name: `sos-track-${effectiveEventId}`, private: false },
          ...(!String(effectiveEventId).startsWith("SOS-LIVE-") ? [`sos-event-${effectiveEventId}`] : []),
        ]
      : [],
    refreshFromServer,
    4000,
    { onEvent: applyDelta },
  );

  // Supabase Realtime postgres_changes subscription for database-backed sos_events & sos_responder_locations
  useEffect(() => {
    const pgFilters = buildSupabasePostgresFilters(effectiveEventId);
    if (!pgFilters) {
      setSupabaseDbLive(false);
      return undefined;
    }

    let active = true;
    let client = null;
    let dbChannel = null;

    ensureSupabaseBrowser()
      .then((sb) => {
        if (!active || !sb) return;
        client = sb;
        dbChannel = sb
          .channel(`live-loc-pg-${effectiveEventId}`)
          .on(
            "postgres_changes",
            { event: "*", schema: "public", table: "sos_events", filter: pgFilters.sosEventFilter },
            (change) => {
              if (!active) return;
              const row = change?.new;
              if (row && row.latitude != null && row.longitude != null) {
                applyDelta({
                  event: "patient_location",
                  payload: {
                    lat: row.latitude,
                    lng: row.longitude,
                    accuracy: row.location_accuracy,
                    updatedAt: row.location_updated_at || row.updated_at || new Date().toISOString(),
                  },
                });
              }
              if (row?.status) {
                applyDelta({
                  event: "updated",
                  payload: { status: row.status, updatedAt: row.updated_at || new Date().toISOString() },
                });
              }
              refreshFromServer().catch(() => {});
            },
          )
          .on(
            "postgres_changes",
            {
              event: "*",
              schema: "public",
              table: "sos_responder_locations",
              filter: pgFilters.responderLocationFilter,
            },
            (change) => {
              if (!active) return;
              const row = change?.new;
              if (row && row.latitude != null && row.longitude != null) {
                applyDelta({
                  event: "responder_location",
                  payload: {
                    latitude: row.latitude,
                    longitude: row.longitude,
                    responderLabel: row.responder_label || "Responder Live",
                    isLive: row.is_live !== false,
                    updatedAt: row.updated_at || new Date().toISOString(),
                  },
                });
              }
              refreshFromServer().catch(() => {});
            },
          )
          .subscribe((status) => {
            if (!active) return;
            setSupabaseDbLive(status === "SUBSCRIBED");
          });
      })
      .catch(() => {});

    return () => {
      active = false;
      setSupabaseDbLive(false);
      if (client && dbChannel) {
        client.removeChannel(dbChannel).catch(() => {});
      }
    };
  }, [effectiveEventId, applyDelta, refreshFromServer]);

  const isConnected = Boolean(supabaseDbLive || realtimeBroadcastConnected);

  useEffect(() => {
    if (typeof onConnectionChange === "function") {
      onConnectionChange(isConnected);
    }
  }, [isConnected, onConnectionChange]);

  const responderLoc = activeData?.responderLocation || null;
  const responderEta = activeData?.responderEta || null;
  const routeSummary = activeData?.routeSummary || null;
  const alternatives = routeSummary?.alternatives || [];

  const patientLocation =
    activeData?.latitude != null && activeData?.longitude != null
      ? {
          lat: Number(activeData.latitude),
          lng: Number(activeData.longitude),
          label: `${activeData.firstName || "Patient"} Live Location`,
        }
      : null;

  const responderPin =
    responderLoc?.latitude != null && responderLoc?.longitude != null
      ? {
          lat: Number(responderLoc.latitude),
          lng: Number(responderLoc.longitude),
          label: responderLoc.responderLabel || "Responder Live Location",
        }
      : null;

  const hospitalPin =
    routeSummary?.bestHospitalLat != null && routeSummary?.bestHospitalLng != null
      ? {
          lat: Number(routeSummary.bestHospitalLat),
          lng: Number(routeSummary.bestHospitalLng),
          name: routeSummary.bestHospitalName || activeData?.hospitalName || "Destination Hospital",
        }
      : null;

  const hasMapPoints = Boolean(patientLocation || responderPin || hospitalPin);
  const lastUpdatedIso = responderLoc?.updatedAt || activeData?.locationUpdatedAt || activeData?.updatedAt;

  if (!hasMapPoints) {
    return (
      <div
        className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-700"
        data-testid="live-location-map-empty"
      >
        <p className="flex items-center gap-2 font-bold text-slate-900">
          <MapPin className="h-4 w-4 text-teal-800" aria-hidden="true" />
          <span>Waiting for first live GPS coordinate from Telegram link or patient device...</span>
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3" aria-label="Live updating emergency map" data-testid="live-location-map">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
        <div className="flex items-center gap-2 font-semibold text-slate-800">
          <Radio
            className={`h-3.5 w-3.5 ${isConnected ? "animate-pulse text-emerald-700" : "text-amber-700"}`}
            aria-hidden="true"
          />
          <span>
            {isConnected ? "Supabase Realtime Live" : "Connecting Realtime Map..."}
          </span>
          {lastEventType && (
            <span className="text-xs font-medium text-teal-800">
              · Synced: {lastEventType.replace("_", " ")}
            </span>
          )}
        </div>
        <div className="flex items-center gap-3 text-slate-600 tabular-nums">
          {patientLocation && (
            <span>
              User Pin: {patientLocation.lat.toFixed(4)}, {patientLocation.lng.toFixed(4)}
            </span>
          )}
          <span className="inline-flex items-center gap-1">
            <Wifi className="h-3 w-3 text-teal-800" aria-hidden="true" />
            <span>{effectiveNowMs == null ? "live" : formatRelativeTrackerAge(lastUpdatedIso, effectiveNowMs)}</span>
          </span>
        </div>
      </div>

      <SosLiveMap
        patientLocation={patientLocation}
        responderLocation={responderPin}
        hospitalLocation={hospitalPin}
        alternatives={alternatives}
        responderPath={responderEta?.coordinates || []}
        selectedAltIndex={selectedAltIdx}
        onSelectAlt={onSelectAlt}
        heightClass={heightClass}
      />

      {alternatives.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {alternatives.slice(0, 3).map((alt, idx) => (
            <button
              key={`track-alt-${idx}`}
              type="button"
              onClick={() => onSelectAlt?.(idx)}
              className={`rounded-lg border px-3 py-1.5 text-xs font-semibold tabular-nums ${
                selectedAltIdx === idx
                  ? "border-teal-800 bg-teal-800 text-white"
                  : "border-slate-300 bg-slate-50 text-slate-800"
              }`}
            >
              Route {idx + 1}: {alt.etaMinutes ?? "?"} min · {alt.distanceKm ?? "?"} km
              {alt.trafficDelayMinutes != null
                ? alt.trafficDelayMinutes > 0
                  ? ` (+${alt.trafficDelayMinutes}m traffic)`
                  : " (clear)"
                : " (No live traffic data)"}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
