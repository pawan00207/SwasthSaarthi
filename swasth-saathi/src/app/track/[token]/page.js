"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  ExternalLink,
  MapPin,
  Navigation,
  PhoneCall,
  Radio,
  ShieldAlert,
  Square,
  Truck,
} from "lucide-react";
import LiveIndicator from "../../../components/LiveIndicator";
import LiveLocationMap from "../../../components/LiveLocationMap";
import SosMonitor from "../../../components/SOSMonitor";

function formatSecondsAgo(iso, nowMs) {
  if (!iso || nowMs == null) return "just now";
  const ts = new Date(iso).getTime();
  if (!Number.isFinite(ts)) return "just now";
  const sec = Math.max(0, Math.round((nowMs - ts) / 1000));
  if (sec < 5) return "just now";
  if (sec < 60) return `${sec} sec ago`;
  return `${Math.round(sec / 60)} min ago`;
}

export default function LiveSosTrackingPage({ params }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [selectedAltIdx, setSelectedAltIdx] = useState(0);
  const [nowMs, setNowMs] = useState(null);

  const [responderPanelOpen, setResponderPanelOpen] = useState(false);
  const [shareRole, setShareRole] = useState("responder");
  const [responderLabel, setResponderLabel] = useState("Ambulance / Responder (Website GPS)");
  const [gpsStreaming, setGpsStreaming] = useState(false);
  const [responderBusy, setResponderBusy] = useState(false);
  const [responderMsg, setResponderMsg] = useState("");
  const [manualLat, setManualLat] = useState("");
  const [manualLng, setManualLng] = useState("");
  const [mapRealtimeConnected, setMapRealtimeConnected] = useState(false);
  const watchIdRef = useRef(null);
  const lastSentAtRef = useRef(0);

  const loadTracking = useCallback(async () => {
    try {
      const res = await fetch(`/api/sos/track/${encodeURIComponent(params.token)}`, { cache: "no-store" });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || "Tracking link is unavailable.");
      setData(payload);
      setError("");
    } catch (err) {
      setError(err.message);
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [params.token]);

  useEffect(() => {
    loadTracking();
  }, [loadTracking]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const sp = new URLSearchParams(window.location.search);
    const paramRole = sp.get("role");
    if (paramRole === "patient" || paramRole === "user") {
      setShareRole("patient");
    }
    if (paramRole === "responder" || paramRole === "patient" || paramRole === "user" || sp.get("share") === "1") {
      setResponderPanelOpen(true);
    }
  }, []);

  useEffect(() => {
    setNowMs(Date.now());
    const ticker = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(ticker);
  }, []);

  const pushResponderUpdate = useCallback(
    async ({ latitude, longitude, accuracy = null, action = "dispatch", isLive = true, roleOverride = null }) => {
      const targetRole = roleOverride || shareRole;
      setResponderBusy(true);
      try {
        const res = await fetch(`/api/sos/track/${encodeURIComponent(params.token)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            role: targetRole,
            action: targetRole === "patient" ? undefined : action,
            latitude,
            longitude,
            accuracy,
            isLive,
            responderLabel: responderLabel.trim() || "Ambulance / Responder (Website GPS)",
          }),
        });
        const payload = await res.json();
        if (!res.ok) throw new Error(payload.error || "Could not update live location.");
        setData(payload);
        if (latitude != null && longitude != null) {
          setManualLat(String(Number(latitude).toFixed(5)));
          setManualLng(String(Number(longitude).toFixed(5)));
          setResponderMsg(
            `Live ${targetRole === "patient" ? "user" : "responder"} GPS updated on map (${Number(latitude).toFixed(4)}, ${Number(longitude).toFixed(4)}) at ${new Date().toLocaleTimeString()}.`,
          );
        } else {
          setResponderMsg(`SOS status updated to ${String(payload.status || action).toUpperCase()}.`);
        }
      } catch (err) {
        setResponderMsg(err.message || "Could not send live location update.");
      } finally {
        setResponderBusy(false);
      }
    },
    [params.token, responderLabel, shareRole],
  );

  const stopLiveGpsShare = useCallback(() => {
    if (watchIdRef.current != null && typeof navigator !== "undefined" && navigator.geolocation) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
    setGpsStreaming(false);
  }, []);

  useEffect(() => {
    return () => {
      if (watchIdRef.current != null && typeof navigator !== "undefined" && navigator.geolocation) {
        navigator.geolocation.clearWatch(watchIdRef.current);
      }
    };
  }, []);

  const startLiveGpsShare = useCallback(() => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setResponderMsg("Browser GPS is unavailable here — enter coordinates below or tap Send Coordinates.");
      return;
    }
    setGpsStreaming(true);
    setResponderMsg("Requesting live browser GPS to stream your real-time location to the patient...");

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        lastSentAtRef.current = Date.now();
        pushResponderUpdate({
          latitude: Number(pos.coords.latitude.toFixed(6)),
          longitude: Number(pos.coords.longitude.toFixed(6)),
          accuracy: pos.coords.accuracy != null ? Math.round(pos.coords.accuracy) : null,
          action: "dispatch",
          isLive: true,
        });
      },
      () => {
        setGpsStreaming(false);
        setResponderMsg("Location permission was blocked. Enter coordinates below or use Send Nearby Responder Pin.");
      },
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 3000 },
    );

    if (watchIdRef.current != null) {
      navigator.geolocation.clearWatch(watchIdRef.current);
    }
    watchIdRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        const now = Date.now();
        if (now - lastSentAtRef.current < 4000) return;
        lastSentAtRef.current = now;
        pushResponderUpdate({
          latitude: Number(pos.coords.latitude.toFixed(6)),
          longitude: Number(pos.coords.longitude.toFixed(6)),
          accuracy: pos.coords.accuracy != null ? Math.round(pos.coords.accuracy) : null,
          action: "dispatch",
          isLive: true,
        });
      },
      () => {},
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 3000 },
    );
  }, [pushResponderUpdate]);

  const responderLoc = data?.responderLocation || null;
  const responderEta = data?.responderEta || null;
  const routeSummary = data?.routeSummary || null;
  const lastUpdateTimestamp = responderLoc?.updatedAt || data?.locationUpdatedAt || data?.updatedAt;

  function buildMapsDirectionsHref() {
    if (
      data?.latitude != null &&
      data?.longitude != null &&
      routeSummary?.bestHospitalLat != null &&
      routeSummary?.bestHospitalLng != null
    ) {
      return `https://www.google.com/maps/dir/?api=1&origin=${data.latitude},${data.longitude}&destination=${routeSummary.bestHospitalLat},${routeSummary.bestHospitalLng}&travelmode=driving`;
    }
    if (data?.latitude != null && data?.longitude != null) {
      return `https://www.google.com/maps?q=${data.latitude},${data.longitude}`;
    }
    return null;
  }

  const mapsHref = buildMapsDirectionsHref();

  return (
    <div className="mx-auto max-w-3xl px-4 py-8">
      <div className="rounded-lg border-2 border-red-700 bg-red-50 p-4 text-center">
        <p className="flex items-center justify-center gap-2 font-bold text-red-950">
          <ShieldAlert className="h-5 w-5" aria-hidden="true" />
          <span>Swasth Saathi Live SOS Tracking</span>
        </p>
        <p className="mt-1 text-xs font-semibold text-red-900">
          SOS supplements, and does not replace, calling 108/112.
        </p>
      </div>

      {loading && (
        <p role="status" className="mt-6 text-center">
          Loading live tracking status...
        </p>
      )}
      {error && (
        <p role="alert" className="mt-6 rounded-lg border border-red-300 bg-red-50 p-4 text-red-950">
          {error}
        </p>
      )}

      {data && (
        <section className="mt-6 space-y-4 rounded-xl border bg-white p-6 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h1 className="text-2xl font-bold text-slate-950">{data.firstName}&apos;s SOS Alert</h1>
              <p className="mt-0.5 text-xs text-slate-600 tabular-nums">
                Last updated {formatSecondsAgo(lastUpdateTimestamp, nowMs)}
                {data.locationAccuracy != null ? ` · Patient GPS ±${Math.round(data.locationAccuracy)}m` : ""}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <LiveIndicator connected={mapRealtimeConnected} />
              <span
                className={`rounded px-3 py-1 text-xs font-extrabold uppercase ${
                  data.isDrill ? "bg-amber-100 text-amber-950" : "bg-red-100 text-red-900"
                }`}
              >
                {data.isDrill ? `DRILL · ${data.status}` : data.status}
              </span>
            </div>
          </div>

          <LiveLocationMap
            trackingToken={params.token}
            trackingData={data}
            onTrackingDataChange={setData}
            onConnectionChange={setMapRealtimeConnected}
            selectedAltIdx={selectedAltIdx}
            onSelectAlt={setSelectedAltIdx}
            heightClass="h-80"
            nowMs={nowMs}
          />

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
              <p className="text-xs font-bold uppercase text-slate-600">Emergency Details</p>
              <p className="mt-1 text-slate-800">
                <strong>Status:</strong> <span className="uppercase">{data.status}</span> · <strong>Needed Bed:</strong>{" "}
                {data.neededBedType}
              </p>
              {data.hospitalName && (
                <p className="mt-1 text-slate-800">
                  <strong>Destination Hospital:</strong> {data.hospitalName}
                </p>
              )}
              {data.addressText && (
                <p className="mt-1 text-slate-700">
                  <strong>Landmark:</strong> {data.addressText}
                </p>
              )}
              {data.latitude != null && data.longitude != null && (
                <p className="mt-1 text-xs text-slate-600 tabular-nums">
                  Patient Coordinates: {Number(data.latitude).toFixed(4)}, {Number(data.longitude).toFixed(4)}
                </p>
              )}
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
              <p className="text-xs font-bold uppercase text-slate-600">Responder &amp; Route ETA</p>
              {responderLoc ? (
                <>
                  <p className="mt-1 font-bold text-emerald-900">
                    {responderLoc.responderLabel || "Responder"} Live ({formatSecondsAgo(responderLoc.updatedAt, nowMs)})
                  </p>
                  <p className="mt-1 text-xs text-slate-700 tabular-nums">
                    {responderEta
                      ? `Responder to patient: ${responderEta.distanceKm} km${
                          responderEta.etaMinutes != null ? ` · ETA ${responderEta.etaMinutes} min` : ""
                        } (${responderEta.trafficLabel})`
                      : `Coordinates: ${responderLoc.latitude.toFixed(4)}, ${responderLoc.longitude.toFixed(4)}`}
                  </p>
                </>
              ) : (
                <p className="mt-1 text-xs text-slate-600">
                  Share responder GPS below or via Telegram Live Location to stream real-time arrival distance.
                </p>
              )}
              {routeSummary && (
                <p className="mt-1 text-xs text-slate-700 tabular-nums">
                  Hospital ETA:{" "}
                  {routeSummary.etaMinutes != null
                    ? `${routeSummary.etaMinutes} min (${routeSummary.distanceKm} km)`
                    : "Calculated"}{" "}
                  · {routeSummary.providerLabel} ({routeSummary.trafficLabel})
                </p>
              )}
            </div>
          </div>

          {/* Responder Live Website GPS & Status Controls */}
          <div className="rounded-xl border-2 border-teal-700 bg-teal-50/70 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="flex items-center gap-2 text-sm font-bold text-teal-950">
                  <Radio className={`h-4 w-4 ${gpsStreaming ? "animate-pulse text-red-600" : "text-teal-800"}`} aria-hidden="true" />
                  <span>Responder Live Location &amp; Dispatch Actions (Website Real-Time)</span>
                </h2>
                <p className="mt-0.5 text-xs text-teal-900">
                  Opened from Telegram notification? Stream your live GPS straight to the patient map in real time.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setResponderPanelOpen((prev) => !prev)}
                className="min-h-[36px] rounded border border-teal-800 bg-white px-3 py-1 text-xs font-bold text-teal-950 hover:bg-teal-100"
              >
                {responderPanelOpen ? "Hide Controls" : "Share Live GPS"}
              </button>
            </div>

            {responderPanelOpen && (
              <div className="mt-3 space-y-3 border-t border-teal-200 pt-3">
                <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Select live GPS broadcast role">
                  <button
                    type="button"
                    aria-pressed={shareRole === "responder"}
                    onClick={() => setShareRole("responder")}
                    className={`rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                      shareRole === "responder"
                        ? "bg-teal-900 text-white"
                        : "border border-teal-300 bg-white text-teal-950 hover:bg-teal-100"
                    }`}
                  >
                    Ambulance / Responder GPS
                  </button>
                  <button
                    type="button"
                    aria-pressed={shareRole === "patient"}
                    onClick={() => setShareRole("patient")}
                    className={`rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                      shareRole === "patient"
                        ? "bg-sky-900 text-white"
                        : "border border-teal-300 bg-white text-teal-950 hover:bg-teal-100"
                    }`}
                  >
                    Patient / User Live Location
                  </button>
                </div>

                <div className="flex flex-wrap items-end gap-2">
                  {shareRole === "responder" && (
                    <label className="min-w-[200px] flex-1 text-xs font-semibold text-slate-800">
                      Responder / Ambulance Callsign
                      <input
                        type="text"
                        value={responderLabel}
                        onChange={(e) => setResponderLabel(e.target.value)}
                        className="mt-1 min-h-[40px] w-full rounded border border-slate-400 bg-white px-3 py-1.5 text-sm"
                      />
                    </label>
                  )}

                  {!gpsStreaming ? (
                    <button
                      type="button"
                      disabled={responderBusy}
                      onClick={startLiveGpsShare}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-teal-800 px-4 py-2 text-xs font-bold text-white hover:bg-teal-900 disabled:opacity-60"
                    >
                      <MapPin className="h-4 w-4" aria-hidden="true" />
                      <span>Start Live Browser GPS</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={stopLiveGpsShare}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-red-700 px-4 py-2 text-xs font-bold text-white hover:bg-red-800"
                    >
                      <Square className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Stop GPS Stream</span>
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={responderBusy}
                    onClick={() => pushResponderUpdate({ action: "acknowledge" })}
                    className="inline-flex min-h-[36px] items-center gap-1 rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-900 hover:bg-slate-100 disabled:opacity-60"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5 text-teal-800" aria-hidden="true" />
                    <span>Acknowledge</span>
                  </button>
                  <button
                    type="button"
                    disabled={responderBusy}
                    onClick={() => pushResponderUpdate({ action: "dispatch" })}
                    className="inline-flex min-h-[36px] items-center gap-1 rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-900 hover:bg-slate-100 disabled:opacity-60"
                  >
                    <Truck className="h-3.5 w-3.5 text-amber-700" aria-hidden="true" />
                    <span>Ambulance Dispatching</span>
                  </button>
                  <button
                    type="button"
                    disabled={responderBusy}
                    onClick={() => pushResponderUpdate({ action: "resolve" })}
                    className="inline-flex min-h-[36px] items-center gap-1 rounded border border-emerald-700 bg-white px-3 py-1.5 text-xs font-bold text-emerald-950 hover:bg-emerald-50 disabled:opacity-60"
                  >
                    <span>Mark Resolved</span>
                  </button>
                </div>

                <div className="flex flex-wrap items-end gap-2">
                  <label className="w-36 text-xs font-semibold text-slate-700">
                    Manual Lat
                    <input
                      type="number"
                      step="0.0001"
                      placeholder={data.latitude ? String(Number(data.latitude) + 0.005) : "28.6180"}
                      value={manualLat}
                      onChange={(e) => setManualLat(e.target.value)}
                      className="mt-1 min-h-[38px] w-full rounded border border-slate-400 bg-white px-2 py-1 text-xs tabular-nums"
                    />
                  </label>
                  <label className="w-36 text-xs font-semibold text-slate-700">
                    Manual Lng
                    <input
                      type="number"
                      step="0.0001"
                      placeholder={data.longitude ? String(Number(data.longitude) - 0.006) : "77.2190"}
                      value={manualLng}
                      onChange={(e) => setManualLng(e.target.value)}
                      className="mt-1 min-h-[38px] w-full rounded border border-slate-400 bg-white px-2 py-1 text-xs tabular-nums"
                    />
                  </label>
                  <button
                    type="button"
                    disabled={responderBusy}
                    onClick={() => {
                      const lat = manualLat !== ""
                        ? Number(manualLat)
                        : Number((Number(data.latitude ?? 28.6129) + 0.0055).toFixed(6));
                      const lng = manualLng !== ""
                        ? Number(manualLng)
                        : Number((Number(data.longitude ?? 77.2295) - 0.0065).toFixed(6));
                      pushResponderUpdate({ latitude: lat, longitude: lng, action: "dispatch", isLive: true });
                    }}
                    className="min-h-[38px] rounded border border-teal-800 bg-white px-3 py-1.5 text-xs font-bold text-teal-900 hover:bg-teal-100 disabled:opacity-60"
                  >
                    Send Live Pin Now
                  </button>
                </div>

                {responderMsg && (
                  <p role="status" className="rounded bg-white px-3 py-2 text-xs font-semibold text-teal-950">
                    {responderMsg}
                  </p>
                )}
              </div>
            )}
          </div>

          {routeSummary?.whyThisHospital?.length > 0 && (
            <div className="rounded-lg bg-slate-50 p-3 text-xs text-slate-700">
              <p className="font-bold text-slate-900">
                {routeSummary.label || "Fastest low-traffic route to best-suited hospital"}
              </p>
              <p className="mt-1">{routeSummary.whyThisHospital.join(" · ")}</p>
            </div>
          )}

          <SosMonitor trackingToken={params.token} eventId={data?.eventId || ""} compact />

          <div className="flex flex-wrap gap-3 border-t pt-4">
            {mapsHref && (
              <a
                href={mapsHref}
                target="_blank"
                rel="noreferrer"
                className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-teal-800 px-4 py-2 font-bold text-white hover:bg-teal-900"
              >
                <Navigation className="h-4 w-4" aria-hidden="true" />
                <span>{routeSummary?.bestHospitalLat ? "Navigate to Hospital" : "Open Live Coordinates"}</span>
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            )}
            <a href="tel:108" className="inline-flex min-h-[44px] items-center gap-1 rounded bg-red-700 px-4 py-2 font-bold text-white">
              <PhoneCall className="h-4 w-4" aria-hidden="true" />
              <span>Call 108</span>
            </a>
            <a href="tel:112" className="inline-flex min-h-[44px] items-center gap-1 rounded bg-red-900 px-4 py-2 font-bold text-white">
              <PhoneCall className="h-4 w-4" aria-hidden="true" />
              <span>Call 112</span>
            </a>
          </div>

          <p className="text-xs text-slate-500">
            Updated {new Date(data.updatedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}
            {data.expiresAt ? ` · Link expires ${new Date(data.expiresAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}` : ""}
          </p>
        </section>
      )}
    </div>
  );
}
