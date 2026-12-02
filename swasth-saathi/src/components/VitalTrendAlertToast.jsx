"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle, X } from "lucide-react";
import {
  HEALTH_METRICS_DISMISSED_DEVIATION_KEY,
  HEALTH_METRICS_STORAGE_KEY,
  INITIAL_HEALTH_METRICS,
  detectMetricDeviations,
} from "../lib/health-metrics";

export default function VitalTrendAlertToast() {
  const [alerts, setAlerts] = useState([]);

  const refreshDeviations = useCallback((explicitAlerts = null) => {
    try {
      const dismissed = JSON.parse(
        localStorage.getItem(HEALTH_METRICS_DISMISSED_DEVIATION_KEY) || "[]",
      );
      const dismissedSet = new Set(Array.isArray(dismissed) ? dismissed : []);

      let detected = Array.isArray(explicitAlerts) ? explicitAlerts : null;
      if (!detected) {
        const saved = JSON.parse(localStorage.getItem(HEALTH_METRICS_STORAGE_KEY) || "null");
        if (!saved || typeof saved !== "object") {
          setAlerts([]);
          return;
        }
        detected = detectMetricDeviations({
          bp: Array.isArray(saved.bp) && saved.bp.length ? saved.bp : INITIAL_HEALTH_METRICS.bp,
          glucose: Array.isArray(saved.glucose) && saved.glucose.length ? saved.glucose : INITIAL_HEALTH_METRICS.glucose,
        });
      }

      setAlerts(detected.filter((item) => !dismissedSet.has(item.id)));
    } catch {
      // Ignore storage errors
    }
  }, []);

  useEffect(() => {
    refreshDeviations();

    const handleDeviationEvent = (event) => {
      refreshDeviations(event?.detail?.alerts || null);
    };
    const handleStorageOrDismiss = () => refreshDeviations();

    window.addEventListener("swasth:vital-deviation-alert", handleDeviationEvent);
    window.addEventListener("swasth:vital-deviation-dismissed", handleStorageOrDismiss);
    window.addEventListener("storage", handleStorageOrDismiss);
    return () => {
      window.removeEventListener("swasth:vital-deviation-alert", handleDeviationEvent);
      window.removeEventListener("swasth:vital-deviation-dismissed", handleStorageOrDismiss);
      window.removeEventListener("storage", handleStorageOrDismiss);
    };
  }, [refreshDeviations]);

  if (alerts.length === 0) return null;
  const primary = alerts[0];
  const isHigh = primary.severity === "high";

  function dismissAlert(id) {
    try {
      const prev = JSON.parse(
        localStorage.getItem(HEALTH_METRICS_DISMISSED_DEVIATION_KEY) || "[]",
      );
      const next = Array.from(new Set([...(Array.isArray(prev) ? prev : []), id]));
      localStorage.setItem(HEALTH_METRICS_DISMISSED_DEVIATION_KEY, JSON.stringify(next));
      window.dispatchEvent(new Event("swasth:vital-deviation-dismissed"));
    } catch {
      // Ignore storage errors
    }
    setAlerts((curr) => curr.filter((item) => item.id !== id));
  }

  return (
    <aside
      role="alert"
      aria-label="Vital trend deviation alert"
      aria-live="assertive"
      className={`fixed top-20 right-4 z-40 w-[min(24rem,calc(100vw-2rem))] rounded-xl border p-3.5 shadow-lg ${
        isHigh
          ? "border-red-400 bg-red-50 text-red-950"
          : "border-amber-400 bg-amber-50 text-amber-950"
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-2.5">
          <div className={`mt-0.5 rounded-lg p-1.5 ${isHigh ? "bg-red-100 text-red-800" : "bg-amber-100 text-amber-800"}`}>
            <AlertTriangle className="h-4 w-4" aria-hidden="true" />
          </div>
          <div className="min-w-0 text-xs">
            <p className="font-extrabold uppercase tracking-wide">
              {primary.label} Trend Deviation
            </p>
            <p className="mt-0.5 font-bold">
              {primary.latestValueLabel} ({primary.deltaLabel})
            </p>
            <p className="mt-1 leading-snug opacity-90">
              30-day average: {primary.baselineLabel}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <Link href="/patient" className="font-bold underline">
                View 30-Day Chart
              </Link>
              <Link href="/consult" className="font-bold underline">
                Consult Doctor
              </Link>
              <button
                type="button"
                onClick={() => dismissAlert(primary.id)}
                className="font-semibold underline"
              >
                Dismiss
              </button>
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => dismissAlert(primary.id)}
          aria-label={`Dismiss ${primary.label} trend deviation notification`}
          className="rounded p-1 hover:bg-black/5"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </aside>
  );
}
