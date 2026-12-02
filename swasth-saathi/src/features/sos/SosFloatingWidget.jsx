"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  MapPin,
  Mic,
  Navigation,
  PhoneCall,
  RefreshCw,
  ShieldAlert,
  Volume2,
} from "lucide-react";
import AccessibleModal from "../../components/AccessibleModal";
import LiveIndicator from "../../components/LiveIndicator";
import SosMonitor from "../../components/SOSMonitor";
import { useI18n } from "../../components/I18nProvider";
import { ensureSupabaseBrowser } from "../../lib/supabase/browser";
import { useRealtimeRefresh } from "../../lib/useRealtimeRefresh";
import { useVoice } from "../../lib/useVoice";

const SosLiveMap = dynamic(() => import("../../components/SosLiveMap"), {
  ssr: false,
  loading: () => <div className="h-56 animate-pulse rounded-lg bg-slate-200" role="status">Loading live SOS map...</div>,
});

function formatSecondsAgo(iso, nowMs) {
  if (!iso) return "just now";
  const ts = new Date(iso).getTime();
  if (!Number.isFinite(ts)) return "just now";
  const sec = Math.max(0, Math.round((nowMs - ts) / 1000));
  if (sec < 5) return "just now";
  if (sec < 60) return `${sec} sec ago`;
  const min = Math.round(sec / 60);
  return `${min} min ago`;
}

export default function SosFloatingWidget() {
  const { t, language } = useI18n();
  const voice = useVoice(language);
  const [open, setOpen] = useState(false);
  const [countdown, setCountdown] = useState(null);
  const [isDrill, setIsDrill] = useState(false);
  const [neededBedType, setNeededBedType] = useState("ICU");
  const [shareLocation, setShareLocation] = useState(false);
  const [addressText, setAddressText] = useState("");
  const [coords, setCoords] = useState({ lat: null, lng: null, accuracy: null, updatedAt: null });
  const [gpsStatus, setGpsStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [sosResult, setSosResult] = useState(null);
  const [liveTrackState, setLiveTrackState] = useState(null);
  const [routingState, setRoutingState] = useState(null);
  const [selectedAltIdx, setSelectedAltIdx] = useState(0);
  const [rerouting, setRerouting] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [error, setError] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [statusIsWarning, setStatusIsWarning] = useState(false);
  const [preAlertedHospitals, setPreAlertedHospitals] = useState({});
  const busyRef = useRef(false);
  const clientRequestIdRef = useRef("");
  const lastLocationPushRef = useRef(0);
  const coordsRef = useRef(coords);
  coordsRef.current = coords;

  const activeEvent = sosResult?.sosEvent || null;
  const isEventOpen = Boolean(
    activeEvent?.id && !["resolved", "cancelled"].includes(String(activeEvent.status || "").toLowerCase()),
  );

  // 1-second ticker for "Last updated X sec ago" while SOS is open
  useEffect(() => {
    if (!open || !isEventOpen) return undefined;
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [open, isEventOpen]);

  const captureLocation = useCallback(() => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setGpsStatus("GPS unavailable — enter landmark/address below.");
      return;
    }
    setGpsStatus("Detecting high-accuracy location...");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const next = {
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6)),
          accuracy: pos.coords.accuracy != null ? Math.round(pos.coords.accuracy) : null,
          updatedAt: new Date().toISOString(),
        };
        setCoords(next);
        setGpsStatus(
          next.accuracy != null
            ? `GPS captured (±${next.accuracy} m)`
            : "GPS coordinates captured.",
        );
      },
      () => {
        setGpsStatus("GPS denied or unavailable — enter your landmark/address below for geocoding.");
      },
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 5000 },
    );
  }, []);

  // Watch patient GPS while open SOS event is active
  useEffect(() => {
    if (!open || !isEventOpen || !shareLocation) return undefined;
    if (typeof navigator === "undefined" || !navigator.geolocation) return undefined;

    const eventId = activeEvent?.id;
    const trackingToken = sosResult?.trackingToken || "";
    const watchId = navigator.geolocation.watchPosition(
      async (pos) => {
        const nextLat = Number(pos.coords.latitude.toFixed(6));
        const nextLng = Number(pos.coords.longitude.toFixed(6));
        const nextAcc = pos.coords.accuracy != null ? Math.round(pos.coords.accuracy) : null;
        const nowIso = new Date().toISOString();
        setCoords({ lat: nextLat, lng: nextLng, accuracy: nextAcc, updatedAt: nowIso });
        setGpsStatus(nextAcc != null ? `Live GPS streaming (±${nextAcc} m)` : "Live GPS streaming");

        const now = Date.now();
        if (eventId && now - lastLocationPushRef.current >= 5000) {
          lastLocationPushRef.current = now;
          try {
            const supabase = await ensureSupabaseBrowser();
            const { data } = (await supabase?.auth.getSession()) || { data: { session: null } };
            await fetch(`/api/sos/${encodeURIComponent(eventId)}`, {
              method: "PATCH",
              headers: {
                "Content-Type": "application/json",
                ...(data.session?.access_token ? { Authorization: `Bearer ${data.session.access_token}` } : {}),
              },
              body: JSON.stringify({
                action: "update-location",
                latitude: nextLat,
                longitude: nextLng,
                accuracy: nextAcc,
                trackingToken,
              }),
            });
          } catch {
            // Non-fatal background update
          }
        }
      },
      () => {},
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 10000 },
    );

    return () => {
      navigator.geolocation.clearWatch(watchId);
    };
  }, [open, isEventOpen, shareLocation, activeEvent?.id, sosResult?.trackingToken]);

  const recomputeRoute = useCallback(async () => {
    const current = coordsRef.current;
    if (current.lat == null || current.lng == null || !activeEvent?.id) return;
    setRerouting(true);
    try {
      const res = await fetch("/api/sos/route", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lat: current.lat,
          lng: current.lng,
          neededBedType,
          eventId: activeEvent.id,
        }),
        cache: "no-store",
      });
      if (!res.ok) return;
      const payload = await res.json();
      setRoutingState(payload);
      if (Array.isArray(payload.rankedHospitals)) {
        setSosResult((curr) => (curr ? {
          ...curr,
          hospitals: payload.rankedHospitals.map((h) => ({
            ...h,
            distance: h.distanceKm ?? h.straightDistanceKm ?? h.distance ?? null,
            neededBedAvailable: h.bedCount ?? 0,
          })),
          routing: payload,
        } : curr));
      }
    } catch {
      // Keep last computed route if transient error occurs
    } finally {
      setRerouting(false);
    }
  }, [activeEvent?.id, neededBedType]);

  // Auto re-route every 30s while SOS event is open
  useEffect(() => {
    if (!open || !isEventOpen) return undefined;
    const interval = setInterval(() => {
      recomputeRoute();
    }, 30_000);
    return () => clearInterval(interval);
  }, [open, isEventOpen, recomputeRoute]);

  const triggerSosNow = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setCountdown(null);
    setBusy(true);
    setError("");
    setStatusMessage("");
    try {
      const supabase = await ensureSupabaseBrowser();
      const { data } = (await supabase?.auth.getSession()) || { data: { session: null } };
      const headers = { "Content-Type": "application/json" };
      if (data.session?.access_token) {
        headers.Authorization = `Bearer ${data.session.access_token}`;
      }
      if (!clientRequestIdRef.current) {
        clientRequestIdRef.current = `sos-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      }
      const response = await fetch("/api/sos", {
        method: "POST",
        headers,
        body: JSON.stringify({
          shareLocation,
          latitude: shareLocation ? coords.lat : null,
          longitude: shareLocation ? coords.lng : null,
          locationAccuracy: shareLocation ? coords.accuracy : null,
          addressText: shareLocation ? addressText : "",
          neededBedType,
          isDrill,
          idempotencyKey: clientRequestIdRef.current,
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not send SOS alert.");
      setSosResult(result);
      setRoutingState(result.routing || null);
      setSelectedAltIdx(0);

      // Update coords if server geocoded landmark when GPS was unavailable
      if (result.sosEvent?.latitude != null && result.sosEvent?.longitude != null && coords.lat == null) {
        setCoords({
          lat: result.sosEvent.latitude,
          lng: result.sosEvent.longitude,
          accuracy: result.sosEvent.locationAccuracy || null,
          updatedAt: result.sosEvent.locationUpdatedAt || new Date().toISOString(),
        });
      }

      const baseMessage = result.message ||
        `${isDrill ? "TEST ALERT" : "SOS"} dispatched to ${result.contactsNotified} opted-in contact(s).`;
      const telegramMessage = result.telegram?.sent
        ? "Telegram alert sent with status & location buttons."
        : result.telegram?.status === "unconfigured"
          ? "Telegram alert not sent: the server bot token or destination chat ID is missing."
          : "Telegram alert not sent: delivery failed; check the bot, chat ID, and server logs.";
      setStatusMessage(`${baseMessage} ${telegramMessage}`);
      setStatusIsWarning(!result.telegram?.sent);
    } catch (err) {
      setError(err.message || t("errors.network"));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [addressText, coords.accuracy, coords.lat, coords.lng, isDrill, neededBedType, shareLocation, t]);

  useEffect(() => {
    if (countdown === null) return undefined;
    if (countdown <= 0) {
      triggerSosNow();
      return undefined;
    }
    const timer = setTimeout(() => setCountdown((c) => (c !== null ? c - 1 : null)), 1000);
    return () => clearTimeout(timer);
  }, [countdown, triggerSosNow]);

  const refreshSosStatus = useCallback(async () => {
    const token = sosResult?.trackingToken;
    const id = sosResult?.sosEvent?.id;
    if (!id) return;

    if (token) {
      try {
        const trackRes = await fetch(`/api/sos/track/${encodeURIComponent(token)}`, { cache: "no-store" });
        if (trackRes.ok) {
          const trackPayload = await trackRes.json();
          setLiveTrackState(trackPayload);
          setSosResult((curr) =>
            curr
              ? {
                  ...curr,
                  sosEvent: {
                    ...curr.sosEvent,
                    status: trackPayload.status || curr.sosEvent.status,
                    updatedAt: trackPayload.updatedAt || curr.sosEvent.updatedAt,
                  },
                }
              : curr,
          );
          return;
        }
      } catch {
        // Fallback to authenticated /api/sos polling below
      }
    }

    if (id.startsWith("SOS-LIVE-")) return;
    const supabase = await ensureSupabaseBrowser();
    const { data } = (await supabase?.auth.getSession()) || { data: { session: null } };
    if (!data.session?.access_token) return;
    const res = await fetch("/api/sos", {
      headers: { Authorization: `Bearer ${data.session.access_token}` },
      cache: "no-store",
    });
    if (!res.ok) return;
    const payload = await res.json();
    const latest = (payload.events || []).find((ev) => ev.id === id);
    if (latest) {
      setSosResult((curr) => (curr ? { ...curr, sosEvent: { ...curr.sosEvent, ...latest } } : curr));
    }
  }, [sosResult?.sosEvent?.id, sosResult?.trackingToken]);

  const realtimeConnected = useRealtimeRefresh(
    sosResult?.sosEvent?.id
      ? [
          { name: `sos-track-${sosResult.sosEvent.id}`, private: false },
          ...(!sosResult.sosEvent.id.startsWith("SOS-LIVE-") ? [`sos-event-${sosResult.sosEvent.id}`] : []),
        ]
      : [],
    refreshSosStatus,
    8000,
  );

  async function markSafe() {
    if (!sosResult?.sosEvent?.id) return;
    setBusy(true);
    try {
      const supabase = await ensureSupabaseBrowser();
      const { data } = (await supabase?.auth.getSession()) || { data: { session: null } };
      const res = await fetch(`/api/sos/${encodeURIComponent(sosResult.sosEvent.id)}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          ...(data.session?.access_token ? { Authorization: `Bearer ${data.session.access_token}` } : {}),
        },
        body: JSON.stringify({
          action: "resolve",
          trackingToken: sosResult.trackingToken || "",
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.error || "Could not send all-clear.");
      setSosResult((curr) => ({ ...curr, sosEvent: { ...curr.sosEvent, ...(payload.sosEvent || {}), status: "resolved" } }));
      setStatusMessage("All-clear sent to opted-in contacts and live tracking closed.");
      setStatusIsWarning(false);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function preAlertHospital(hospital) {
    const sosEvent = sosResult?.sosEvent;
    if (!sosEvent?.id) {
      setError("Create an SOS alert before sending a hospital pre-alert.");
      return;
    }
    setError("");
    try {
      const supabase = await ensureSupabaseBrowser();
      const { data } = (await supabase?.auth.getSession()) || { data: { session: null } };
      const isLocalEvent = sosEvent.id.startsWith("SOS-LIVE-");
      const res = await fetch(
        isLocalEvent ? "/api/sos/pre-alert" : `/api/sos/${encodeURIComponent(sosEvent.id)}`,
        {
          method: isLocalEvent ? "POST" : "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${data.session?.access_token || ""}`,
          },
          body: JSON.stringify(
            isLocalEvent
              ? {
                  sosId: sosEvent.id,
                  hospitalId: hospital.id,
                  hospitalName: hospital.name,
                  bedType: sosEvent.neededBedType || neededBedType,
                  isDrill: Boolean(sosEvent.isDrill),
                }
              : { action: "pre-alert", hospitalId: hospital.id, hospitalName: hospital.name },
          ),
        },
      );
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || "Could not pre-alert hospital.");
      setPreAlertedHospitals((prev) => ({ ...prev, [hospital.id]: true }));
      setStatusMessage(`Telegram pre-alert sent for ${payload.hospitalName}.`);
      setStatusIsWarning(false);
    } catch (err) {
      setError(err.message || "Could not send Telegram pre-alert.");
    }
  }

  function openSosModal() {
    setOpen(true);
    setError("");
    setStatusMessage("");
    setStatusIsWarning(false);
    setSosResult(null);
    setLiveTrackState(null);
    setRoutingState(null);
    setSelectedAltIdx(0);
    setPreAlertedHospitals({});
    setShareLocation(true);
    setCoords({ lat: null, lng: null, accuracy: null, updatedAt: null });
    setGpsStatus("Detecting high-accuracy location...");
    captureLocation();
    clientRequestIdRef.current = `sos-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  }

  const smsFallbackBody = encodeURIComponent(
    `${isDrill ? "TEST ALERT: " : "EMERGENCY SOS: "}Need ${neededBedType} bed. Location: ${
      shareLocation
        ? (coords.lat != null ? `https://www.google.com/maps?q=${coords.lat},${coords.lng}` : (addressText || "Location unavailable"))
        : "Not shared"
    }`,
  );

  const activeRouting = routingState || sosResult?.routing || null;
  const bestHospital = activeRouting?.bestHospital || sosResult?.hospitals?.[0] || null;
  const alternatives = activeRouting?.alternatives || bestHospital?.route?.alternatives || [];
  const selectedAlt = alternatives[selectedAltIdx] || alternatives[0] || null;
  const responderLoc = liveTrackState?.responderLocation || null;
  const responderEta = liveTrackState?.responderEta || null;
  const displayPatientLat = coords.lat ?? activeEvent?.latitude ?? null;
  const displayPatientLng = coords.lng ?? activeEvent?.longitude ?? null;
  const hasMapPoints = Boolean(
    (displayPatientLat != null && displayPatientLng != null) ||
    (responderLoc?.latitude != null && responderLoc?.longitude != null) ||
    (bestHospital?.lat != null && bestHospital?.lng != null),
  );

  function buildGoogleMapsDirectionsUrl(hospital) {
    const url = new URL("https://www.google.com/maps/dir/");
    url.searchParams.set("api", "1");
    if (displayPatientLat != null && displayPatientLng != null) {
      url.searchParams.set("origin", `${displayPatientLat},${displayPatientLng}`);
    }
    if (hospital?.lat != null && hospital?.lng != null) {
      url.searchParams.set("destination", `${hospital.lat},${hospital.lng}`);
    } else if (hospital?.name) {
      url.searchParams.set("destination", hospital.name);
    }
    url.searchParams.set("travelmode", "driving");
    return url.toString();
  }

  const lastUpdateTimestamp = responderLoc?.updatedAt || liveTrackState?.updatedAt || coords.updatedAt || activeEvent?.updatedAt;

  return (
    <>
      <button
        type="button"
        onClick={openSosModal}
        aria-label={t("sos.buttonLabel")}
        className="site-utility-action fixed bottom-5 left-5 z-40 flex min-h-11 items-center gap-2 rounded-lg border border-white bg-red-800 px-4 py-2 text-sm font-semibold text-white shadow-md hover:bg-red-900"
      >
        <ShieldAlert className="h-5 w-5" aria-hidden="true" />
        <span>SOS</span>
      </button>

      <AccessibleModal
        open={open}
        onClose={() => {
          setCountdown(null);
          setOpen(false);
        }}
        titleId="sos-modal-title"
        title={t("sos.modalTitle")}
        maxWidth="max-w-3xl"
      >
        <div className="space-y-4">
          <div className="rounded-lg border-2 border-red-700 bg-red-50 p-3 text-sm font-semibold text-red-950">
            <p>{t("sos.disclaimer")}</p>
            {language !== "en" && (
              <p className="mt-1 text-xs text-red-900">
                {t("shell.englishOriginal")}: SOS supplements, and does not replace, calling 108/112.
              </p>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <a
              href="tel:108"
              className="flex min-h-[54px] items-center justify-center gap-2 rounded-xl bg-red-700 px-4 py-3 text-lg font-extrabold text-white shadow hover:bg-red-800 focus:outline-none focus:ring-4 focus:ring-red-300"
            >
              <PhoneCall className="h-5 w-5" aria-hidden="true" />
              <span>{t("sos.call108")}</span>
            </a>
            <a
              href="tel:112"
              className="flex min-h-[54px] items-center justify-center gap-2 rounded-xl bg-red-900 px-4 py-3 text-lg font-extrabold text-white shadow hover:bg-slate-900 focus:outline-none focus:ring-4 focus:ring-red-300"
            >
              <PhoneCall className="h-5 w-5" aria-hidden="true" />
              <span>{t("sos.call112")}</span>
            </a>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <Link
              href="/sos"
              onClick={() => setOpen(false)}
              className="text-sm font-semibold text-teal-900 underline"
            >
              Manage Emergency Contacts &amp; QR Card
            </Link>
            {voice.ttsSupported && (
              <button
                type="button"
                onClick={() =>
                  voice.speak(
                    `${t("sos.disclaimer")} ${t("sos.call108")}. ${t("sos.call112")}.`,
                  )
                }
                className="inline-flex min-h-[44px] items-center gap-1 rounded border border-slate-400 px-3 py-1 text-xs font-semibold text-slate-900 hover:bg-slate-100"
              >
                <Volume2 className="h-4 w-4" aria-hidden="true" />
                <span>{t("sos.voiceRead")}</span>
              </button>
            )}
          </div>

          {!sosResult && (
            <div className="space-y-3 rounded-lg border border-slate-300 bg-slate-50 p-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block text-sm font-semibold text-slate-900">
                  {t("sos.neededBed")}
                  <select
                    className="mt-1 min-h-[44px] w-full rounded border border-slate-400 bg-white px-3 py-2"
                    value={neededBedType}
                    onChange={(e) => setNeededBedType(e.target.value)}
                  >
                    <option value="ICU">ICU</option>
                    <option value="Oxygen">Oxygen</option>
                    <option value="Ventilator">Ventilator</option>
                    <option value="Pediatric">Pediatric</option>
                    <option value="General">General</option>
                  </select>
                </label>

                <div className="flex items-end">
                  <label className="flex min-h-[44px] cursor-pointer items-center gap-2 rounded border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-900">
                    <input
                      type="checkbox"
                      className="h-5 w-5"
                      checked={isDrill}
                      onChange={(e) => setIsDrill(e.target.checked)}
                    />
                    <span>{t("sos.drillLabel")}</span>
                  </label>
                </div>
              </div>

              <div className="space-y-2">
                <label className="flex min-h-[40px] cursor-pointer items-center gap-2 rounded border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-900">
                  <input
                    type="checkbox"
                    className="h-5 w-5"
                    checked={shareLocation}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setShareLocation(next);
                      if (next && coords.lat == null) {
                        captureLocation();
                      }
                    }}
                  />
                  <span>Share my live GPS / landmark location with SOS &amp; routing</span>
                </label>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label htmlFor="sos-address-input" className="text-sm font-semibold text-slate-900">
                    Location / Landmark (geocoded automatically if GPS is off)
                  </label>
                  <div className="flex items-center gap-2">
                    <span className="inline-flex items-center gap-1 text-xs text-slate-700">
                      <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
                      {shareLocation && coords.lat != null
                        ? `${coords.lat}, ${coords.lng}${coords.accuracy ? ` (±${coords.accuracy}m)` : ""}`
                        : gpsStatus}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setShareLocation(true);
                        captureLocation();
                      }}
                      className="rounded border border-teal-700 bg-white px-2 py-1 text-xs font-semibold text-teal-900 hover:bg-teal-50"
                    >
                      Share GPS
                    </button>
                  </div>
                </div>
                <div className="mt-1 flex gap-2">
                  <input
                    id="sos-address-input"
                    type="text"
                    placeholder="Street, landmark, or area (shared only if enabled above)"
                    className="min-h-[44px] flex-1 rounded border border-slate-400 bg-white px-3 py-2 text-sm"
                    value={addressText}
                    onChange={(e) => {
                      const val = e.target.value;
                      setAddressText(val);
                      if (val.trim()) setShareLocation(true);
                    }}
                  />
                  {voice.supported && (
                    <button
                      type="button"
                      onClick={() =>
                        voice.listening
                          ? voice.stopListening()
                          : voice.listen((text) => {
                              setShareLocation(true);
                              setAddressText((prev) => (prev ? `${prev} ${text}` : text));
                            })
                      }
                      aria-label={t("sos.voiceInput")}
                      className={`min-h-[44px] rounded border px-3 py-2 text-sm font-semibold ${
                        voice.listening ? "border-red-700 bg-red-100 text-red-900" : "border-slate-400 bg-white text-slate-900"
                      }`}
                    >
                      <Mic className="h-4 w-4" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>

              {countdown !== null ? (
                <div className="rounded-lg border-2 border-red-700 bg-red-100 p-4 text-center" role="alert">
                  <p className="text-lg font-extrabold text-red-950">
                    {t("sos.countdownText", { seconds: countdown })}
                  </p>
                  <div className="mt-3 flex flex-wrap justify-center gap-3">
                    <button
                      type="button"
                      onClick={() => setCountdown(null)}
                      className="min-h-[48px] rounded-lg border-2 border-slate-900 bg-white px-6 py-2 text-base font-extrabold text-slate-950"
                    >
                      {t("sos.cancelCountdown")}
                    </button>
                    <button
                      type="button"
                      onClick={triggerSosNow}
                      className="min-h-[48px] rounded-lg bg-red-700 px-6 py-2 text-base font-extrabold text-white"
                    >
                      {t("sos.triggerNow")}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap gap-3">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setCountdown(5)}
                    className="min-h-[48px] flex-1 rounded-lg bg-red-700 px-5 py-3 text-base font-extrabold text-white hover:bg-red-800 disabled:opacity-60"
                  >
                    {busy ? "Sending SOS..." : "Start 5s SOS Countdown"}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={triggerSosNow}
                    className="min-h-[48px] rounded-lg border-2 border-red-800 bg-white px-4 py-3 text-sm font-bold text-red-900 hover:bg-red-50 disabled:opacity-60"
                  >
                    {t("sos.triggerNow")}
                  </button>
                </div>
              )}
            </div>
          )}

          {error && (
            <div role="alert" className="space-y-2 rounded-lg border-2 border-red-700 bg-red-50 p-3 text-sm text-red-950">
              <p className="font-bold">{error}</p>
              <div className="flex flex-wrap gap-2">
                <a
                  href={`sms:?body=${smsFallbackBody}`}
                  className="inline-flex min-h-[44px] items-center rounded bg-slate-900 px-4 py-2 font-bold text-white"
                >
                  {t("sos.offlineSms")}
                </a>
                <button
                  type="button"
                  onClick={triggerSosNow}
                  className="min-h-[44px] rounded border-2 border-red-800 bg-white px-4 py-2 font-bold text-red-900"
                >
                  {t("sos.retry")}
                </button>
              </div>
            </div>
          )}

          {statusMessage && (
            <div
              role={statusIsWarning ? "alert" : "status"}
              className={`rounded-lg border p-3 text-sm font-semibold ${
                statusIsWarning
                  ? "border-amber-700 bg-amber-50 text-amber-950"
                  : "border-teal-700 bg-teal-50 text-teal-950"
              }`}
            >
              {statusMessage}
            </div>
          )}

          {sosResult && (
            <div className="space-y-4">
              {/* Live SOS Status & Responder Tracking Summary */}
              <div className="rounded-lg border border-slate-300 bg-white p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="text-xs font-bold uppercase text-slate-600">
                      {sosResult.sosEvent?.isDrill ? "TEST ALERT DRILL" : "SOS ACTIVE"}
                    </span>
                    <p className="text-base font-bold text-slate-950">
                      Status:{" "}
                      <span className="uppercase text-red-800">{sosResult.sosEvent?.status}</span>
                    </p>
                    <p className="text-xs text-slate-600">
                      Last updated {formatSecondsAgo(lastUpdateTimestamp, nowMs)}
                      {coords.accuracy != null ? ` · GPS accuracy ±${coords.accuracy}m` : ""}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <LiveIndicator connected={realtimeConnected} />
                    {["acknowledged", "dispatching"].includes(String(sosResult.sosEvent?.status || "").toLowerCase()) && (
                      <span className="inline-flex items-center gap-1 rounded bg-green-100 px-2.5 py-1 text-xs font-bold text-green-950">
                        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                        {String(sosResult.sosEvent.status).toUpperCase()}
                      </span>
                    )}
                  </div>
                </div>

                {/* Live Responder Location Banner */}
                {responderLoc ? (
                  <div className="mt-3 rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-xs text-emerald-950">
                    <p className="font-bold">
                      {responderLoc.responderLabel || "Responder"} Live Location Active{" "}
                      ({formatSecondsAgo(responderLoc.updatedAt, nowMs)})
                    </p>
                    <p className="mt-0.5 tabular-nums">
                      {responderEta
                        ? `Responder distance: ${responderEta.distanceKm} km${responderEta.etaMinutes != null ? ` · ETA ${responderEta.etaMinutes} min` : ""} (${responderEta.trafficLabel})`
                        : `Coordinates: ${responderLoc.latitude.toFixed(4)}, ${responderLoc.longitude.toFixed(4)}`}
                    </p>
                  </div>
                ) : (
                  <p className="mt-2 text-xs text-slate-600">
                    Awaiting responder Telegram live location share (responders can tap &quot;Share my location&quot; in Telegram).
                  </p>
                )}

                {sosResult.trackingUrl && (
                  <p className="mt-2 break-all text-xs text-slate-700">
                    Shareable Live Tracking Link (2h expiry):{" "}
                    <a href={sosResult.trackingUrl} target="_blank" rel="noreferrer" className="font-semibold text-teal-900 underline">
                      {sosResult.trackingUrl}
                    </a>
                  </p>
                )}

                <div className="mt-3 flex flex-wrap gap-2">
                  {sosResult.sosEvent?.status !== "resolved" && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={markSafe}
                      className="min-h-[44px] rounded-lg bg-green-800 px-4 py-2 text-sm font-bold text-white hover:bg-green-900"
                    >
                      {t("sos.imSafe")}
                    </button>
                  )}
                  {displayPatientLat != null && displayPatientLng != null && (
                    <button
                      type="button"
                      disabled={rerouting}
                      onClick={recomputeRoute}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-teal-800 px-3 py-2 text-xs font-bold text-teal-900 hover:bg-teal-50 disabled:opacity-60"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${rerouting ? "animate-spin" : ""}`} aria-hidden="true" />
                      <span>{rerouting ? "Re-routing..." : "Refresh Traffic Route"}</span>
                    </button>
                  )}
                  <a
                    href={`sms:?body=${smsFallbackBody}`}
                    className="inline-flex min-h-[44px] items-center rounded-lg border border-slate-400 px-4 py-2 text-sm font-semibold text-slate-900"
                  >
                    {t("sos.offlineSms")}
                  </a>
                </div>
              </div>

              <SosMonitor
                trackingToken={sosResult?.trackingToken || ""}
                eventId={sosResult?.sosEvent?.id || ""}
                compact
              />

              {/* Live Map + Fastest Low-Traffic Hospital Route */}
              {hasMapPoints && (
                <div className="space-y-3 rounded-lg border border-slate-300 bg-white p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-bold uppercase tracking-wide text-teal-800">
                        {bestHospital?.label || "Fastest low-traffic route to best-suited hospital"}
                      </p>
                      <h3 className="text-base font-bold text-slate-950">
                        {bestHospital?.name || "Live Location Map"}
                        {selectedAlt?.etaMinutes != null
                          ? ` · ${selectedAlt.etaMinutes} min (${selectedAlt.distanceKm} km)`
                          : ""}
                      </h3>
                    </div>
                    <div className="text-right text-xs">
                      <p className="font-bold text-slate-800">{activeRouting?.providerLabel || "Routing"}</p>
                      <p className={activeRouting?.liveTraffic ? "font-semibold text-emerald-700" : "font-semibold text-amber-800"}>
                        {activeRouting?.trafficLabel || "No live traffic data"}
                      </p>
                    </div>
                  </div>

                  <SosLiveMap
                    patientLocation={displayPatientLat != null && displayPatientLng != null ? { lat: displayPatientLat, lng: displayPatientLng } : null}
                    responderLocation={responderLoc ? { lat: responderLoc.latitude, lng: responderLoc.longitude, label: responderLoc.responderLabel } : null}
                    hospitalLocation={bestHospital?.lat != null && bestHospital?.lng != null ? { lat: bestHospital.lat, lng: bestHospital.lng, name: bestHospital.name } : null}
                    alternatives={alternatives}
                    responderPath={responderEta?.coordinates || []}
                    selectedAltIndex={selectedAltIdx}
                    onSelectAlt={setSelectedAltIdx}
                    heightClass="h-60"
                  />

                  {alternatives.length > 0 && (
                    <div className="flex flex-wrap gap-2" aria-label="Alternative routes">
                      {alternatives.slice(0, 3).map((alt, idx) => (
                        <button
                          key={`alt-${idx}`}
                          type="button"
                          onClick={() => setSelectedAltIdx(idx)}
                          className={`rounded-lg border px-3 py-1.5 text-xs font-semibold tabular-nums ${
                            selectedAltIdx === idx
                              ? "border-teal-800 bg-teal-800 text-white"
                              : "border-slate-300 bg-slate-50 text-slate-800 hover:bg-slate-100"
                          }`}
                        >
                          Route {idx + 1}: {alt.etaMinutes ?? "?"} min · {alt.distanceKm ?? "?"} km
                          {alt.trafficDelayMinutes != null
                            ? alt.trafficDelayMinutes > 0
                              ? ` (+${alt.trafficDelayMinutes}m traffic)`
                              : " (low traffic)"
                            : " (no live traffic)"}
                        </button>
                      ))}
                    </div>
                  )}

                  {bestHospital?.whyThisHospital?.length > 0 && (
                    <div className="rounded-lg bg-slate-50 p-3 text-xs text-slate-700">
                      <p className="font-bold text-slate-900">Why this hospital:</p>
                      <p className="mt-1">{bestHospital.whyThisHospital.join(" · ")}</p>
                    </div>
                  )}
                </div>
              )}

              {/* Ranked Candidate Hospitals */}
              <div>
                <h3 className="flex items-center gap-2 text-base font-bold text-slate-950">
                  <AlertTriangle className="h-4 w-4 text-amber-700" aria-hidden="true" />
                  <span>{t("sos.nearestHospitals")} (Ranked by Traffic ETA &amp; Bed Freshness)</span>
                </h3>
                <div className="mt-2 space-y-2">
                  {(sosResult.hospitals || []).map((h, idx) => (
                    <article key={h.id} className="rounded-lg border border-slate-300 bg-white p-3 text-sm">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <p className="font-bold text-slate-950">
                            {idx === 0 ? "Recommended · " : ""}{h.name}
                          </p>
                          <p className="text-xs text-slate-700 tabular-nums">
                            {h.city || "Nearby"}
                            {h.etaMinutes != null ? ` · ETA ${h.etaMinutes} min` : ""}
                            {h.distanceKm != null ? ` (${h.distanceKm} km)` : ""}
                            {` · ${neededBedType}: `}
                            <strong>{h.bedCount != null ? h.bedCount : "Unverified"}</strong>
                            {h.freshnessLabel ? ` · ${h.freshnessLabel}` : ""}
                          </p>
                        </div>
                        <span className="text-xs font-bold text-slate-700">
                          {h.isSeedFallback
                            ? "Fallback Directory"
                            : h.source === "openstreetmap-overpass"
                              ? "OSM Facility"
                              : h.bedFresh
                                ? "Live Beds (<6h)"
                                : "Database"}
                        </span>
                      </div>
                      <div className="mt-2 flex flex-wrap gap-2">
                        <a
                          href={buildGoogleMapsDirectionsUrl(h)}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex min-h-[40px] items-center gap-1 rounded border border-teal-800 px-3 py-1.5 text-xs font-bold text-teal-900 hover:bg-teal-50"
                        >
                          <Navigation className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Navigate</span>
                          <ExternalLink className="h-3 w-3" aria-hidden="true" />
                        </a>
                        <Link
                          href={`/beds?hospitalId=${encodeURIComponent(h.id)}&hospitalName=${encodeURIComponent(h.name)}&requestBed=1&bedType=${encodeURIComponent(neededBedType)}`}
                          onClick={() => setOpen(false)}
                          className="inline-flex min-h-[40px] items-center rounded bg-teal-800 px-3 py-1.5 text-xs font-bold text-white hover:bg-teal-900"
                        >
                          {t("sos.oneTapRequest")}
                        </Link>
                        <button
                          type="button"
                          disabled={Boolean(preAlertedHospitals[h.id])}
                          onClick={() => preAlertHospital(h)}
                          className="min-h-[40px] rounded border border-amber-800 px-3 py-1.5 text-xs font-bold text-amber-950 disabled:opacity-60"
                        >
                          {preAlertedHospitals[h.id] ? "Pre-alerted" : t("sos.preAlertHospital")}
                        </button>
                      </div>
                    </article>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </AccessibleModal>
    </>
  );
}
