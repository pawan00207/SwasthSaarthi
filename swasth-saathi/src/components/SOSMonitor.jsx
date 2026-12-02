"use client";

import { useEffect, useState } from "react";

function formatUpdatedAt(value) {
  if (!value) return "Not available";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Not available" : date.toLocaleTimeString();
}

export default function SosMonitor({ trackingToken = "", eventId = "", compact = false }) {
  const [monitor, setMonitor] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let disposed = false;
    let requestInFlight = false;
    const controller = new AbortController();
    const query = new URLSearchParams();
    if (trackingToken) query.set("token", trackingToken);
    if (eventId) query.set("eventId", eventId);
    const endpoint = `/api/sos/monitor${query.size ? `?${query}` : ""}`;

    async function refresh() {
      if (requestInFlight) return;
      requestInFlight = true;
      try {
        const response = await fetch(endpoint, { cache: "no-store", signal: controller.signal });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error || "Could not load SOS monitoring data.");
        if (!disposed) {
          setMonitor(payload);
          setError("");
        }
      } catch (reason) {
        if (!disposed && reason.name !== "AbortError") {
          setError(reason.message || "Could not load SOS monitoring data.");
        }
      } finally {
        requestInFlight = false;
        if (!disposed) setLoading(false);
      }
    }

    refresh();
    const timer = window.setInterval(refresh, 10000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      controller.abort();
    };
  }, [trackingToken, eventId]);

  const event = monitor?.activeEvent;
  const panelClass = compact ? "p-3 text-xs" : "p-4 text-sm";

  return (
    <section className={`rounded-lg border border-slate-300 bg-white ${panelClass}`} aria-label="SOS live monitor">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-bold text-slate-950">SOS Live Monitor</h2>
        <span className="rounded-full bg-slate-100 px-2.5 py-1 font-semibold text-slate-700" aria-live="polite">
          {loading ? "Connecting…" : event?.status || "No active event"}
        </span>
      </div>

      {error ? (
        <p className="mt-2 text-red-800" role="alert">{error}</p>
      ) : event ? (
        <dl className="mt-3 grid gap-x-4 gap-y-2 sm:grid-cols-2">
          <div>
            <dt className="font-semibold text-slate-700">Event</dt>
            <dd className="break-all">{event.eventId}</dd>
          </div>
          <div>
            <dt className="font-semibold text-slate-700">Patient location updated</dt>
            <dd>{formatUpdatedAt(event.patientLocationUpdatedAt)}</dd>
          </div>
          <div>
            <dt className="font-semibold text-slate-700">Responder</dt>
            <dd>
              {event.responderCoordinates
                ? `${event.responderCoordinates.label}${event.responderCoordinates.isLive ? " · live" : ""}`
                : "Awaiting responder location"}
            </dd>
          </div>
          <div>
            <dt className="font-semibold text-slate-700">Routing</dt>
            <dd>
              {event.routeProviderLabel || monitor?.routing?.activeProviderLabel || "Not available"}
              {event.etaMinutes != null ? ` · ${event.etaMinutes} min` : ""}
            </dd>
          </div>
          {event.hospitalName && (
            <div>
              <dt className="font-semibold text-slate-700">Destination</dt>
              <dd>{event.hospitalName}</dd>
            </div>
          )}
          {event.responderLocationUpdatedAt && (
            <div>
              <dt className="font-semibold text-slate-700">Responder location updated</dt>
              <dd>{formatUpdatedAt(event.responderLocationUpdatedAt)}</dd>
            </div>
          )}
        </dl>
      ) : (
        <p className="mt-2 text-slate-700">
          {loading ? "Checking for SOS updates…" : "No active SOS event is available."}
        </p>
      )}
      {!error && monitor?.routing && (
        <p className="mt-3 text-slate-600">
          {monitor.routing.trafficLabel} · refreshed every 10 seconds
        </p>
      )}
    </section>
  );
}

export { SosMonitor as SOSMonitor };
