"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  Activity,
  AlertTriangle,
  BellRing,
  CalendarDays,
  CheckCircle2,
  Plus,
  TrendingDown,
  TrendingUp,
  X,
} from "lucide-react";
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  HEALTH_METRICS_DISMISSED_DEVIATION_KEY,
  HEALTH_METRICS_STORAGE_KEY,
  INITIAL_HEALTH_METRICS,
  METRIC_CONFIG,
  computeMetricStats,
  detectMetricDeviations,
  filterEntriesWithinDays,
  formatShortMetricDate,
  sortMetricEntries,
} from "../lib/health-metrics";

const TARGET_LINES = {
  bp: [
    { y: 120, label: "Target Systolic (120)", color: "#0f766e" },
    { y: 80, label: "Target Diastolic (80)", color: "#0369a1" },
  ],
  glucose: [{ y: 100, label: "Fasting Target (100 mg/dL)", color: "#0f766e" }],
  hr: [{ y: 100, label: "Upper Resting (100 bpm)", color: "#b91c1c" }],
  spo2: [{ y: 95, label: "Healthy Floor (95%)", color: "#0369a1" }],
};

export default function HealthMetricsChart() {
  const [activeMetric, setActiveMetric] = useState("bp");
  const [windowDays, setWindowDays] = useState(30);
  const [metricsByType, setMetricsByType] = useState(INITIAL_HEALTH_METRICS);
  const [formOpen, setFormOpen] = useState(false);
  const [recordedAt, setRecordedAt] = useState(() => new Date().toISOString().slice(0, 10));
  const [primaryInput, setPrimaryInput] = useState("");
  const [secondaryInput, setSecondaryInput] = useState("");
  const [formMessage, setFormMessage] = useState("");
  const [dismissedAlertIds, setDismissedAlertIds] = useState([]);

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(HEALTH_METRICS_STORAGE_KEY) || "null");
      if (saved && typeof saved === "object") {
        setMetricsByType((curr) => ({
          bp: Array.isArray(saved.bp) && saved.bp.length ? saved.bp : curr.bp,
          hr: Array.isArray(saved.hr) && saved.hr.length ? saved.hr : curr.hr,
          glucose: Array.isArray(saved.glucose) && saved.glucose.length ? saved.glucose : curr.glucose,
          spo2: Array.isArray(saved.spo2) && saved.spo2.length ? saved.spo2 : curr.spo2,
        }));
      }
      const dismissed = JSON.parse(
        localStorage.getItem(HEALTH_METRICS_DISMISSED_DEVIATION_KEY) || "[]",
      );
      if (Array.isArray(dismissed)) setDismissedAlertIds(dismissed);
    } catch {
      // Fallback cleanly to initial readings
    }
  }, []);

  const config = METRIC_CONFIG[activeMetric] || METRIC_CONFIG.bp;
  const chartData = useMemo(() => {
    const raw = sortMetricEntries(metricsByType[activeMetric] || []);
    return windowDays > 0 ? filterEntriesWithinDays(raw, windowDays) : raw;
  }, [metricsByType, activeMetric, windowDays]);

  const stats = useMemo(
    () => computeMetricStats(activeMetric, chartData),
    [activeMetric, chartData],
  );

  const deviationAlerts = useMemo(
    () => detectMetricDeviations(metricsByType),
    [metricsByType],
  );
  const activeAlerts = useMemo(
    () => deviationAlerts.filter((alert) => !dismissedAlertIds.includes(alert.id)),
    [deviationAlerts, dismissedAlertIds],
  );

  function dismissAlert(alertId) {
    const next = Array.from(new Set([...dismissedAlertIds, alertId]));
    setDismissedAlertIds(next);
    try {
      localStorage.setItem(HEALTH_METRICS_DISMISSED_DEVIATION_KEY, JSON.stringify(next));
      window.dispatchEvent(new Event("swasth:vital-deviation-dismissed"));
    } catch {
      // Ignore storage errors
    }
  }

  function handleAddReading(event) {
    event.preventDefault();
    setFormMessage("");
    const num1 = Number(primaryInput);
    if (!Number.isFinite(num1) || num1 <= 0) {
      setFormMessage("Enter a valid numeric reading.");
      return;
    }

    let entry;
    if (activeMetric === "bp") {
      const num2 = Number(secondaryInput);
      if (!Number.isFinite(num2) || num2 <= 0) {
        setFormMessage("Enter both systolic and diastolic values.");
        return;
      }
      entry = {
        id: `bp-${Date.now()}`,
        recordedAt,
        label: formatShortMetricDate(recordedAt),
        systolic: Math.round(num1),
        diastolic: Math.round(num2),
      };
    } else {
      entry = {
        id: `${activeMetric}-${Date.now()}`,
        recordedAt,
        label: formatShortMetricDate(recordedAt),
        value: Number(num1.toFixed(1)),
      };
    }

    const updated = {
      ...metricsByType,
      [activeMetric]: sortMetricEntries([...(metricsByType[activeMetric] || []), entry]),
    };
    setMetricsByType(updated);
    try {
      localStorage.setItem(HEALTH_METRICS_STORAGE_KEY, JSON.stringify(updated));
    } catch {
      // Ignore quota errors
    }

    const nextDeviations = detectMetricDeviations(updated);
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("swasth:vital-deviation-alert", {
          detail: { alerts: nextDeviations },
        }),
      );
      const matching = nextDeviations.find((a) => a.metricKey === activeMetric);
      if (matching && "Notification" in window && Notification.permission === "granted") {
        try {
          new Notification(`Vital Trend Deviation: ${matching.label}`, {
            body: matching.message,
            icon: "/favicon.png",
            tag: matching.id,
          });
        } catch {
          // Ignore environments blocking Notification constructor
        }
      }
    }

    setPrimaryInput("");
    setSecondaryInput("");
    setFormOpen(false);
    setFormMessage(`Logged ${config.label} reading for ${entry.label}.`);
  }

  const targetLines = TARGET_LINES[activeMetric] || [];

  return (
    <section
      aria-label="Recent health metrics trends"
      className="rounded-xl border border-slate-200 bg-white p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="flex items-center gap-2 text-base font-bold text-slate-950">
              <Activity className="h-4 w-4 text-teal-800" aria-hidden="true" />
              <span>30-Day Health Metrics Trends (Blood Pressure &amp; Glucose)</span>
            </h2>
            <span className="inline-flex items-center gap-1 rounded-md border border-teal-200 bg-teal-50 px-2 py-0.5 text-[11px] font-bold text-teal-900">
              <CalendarDays className="h-3 w-3" aria-hidden="true" />
              <span>{windowDays > 0 ? `Last ${windowDays} Days` : "All Readings"}</span>
            </span>
            {activeAlerts.length === 0 ? (
              <span className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-900">
                <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                <span>BP &amp; Glucose within 30-day baseline</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-red-50 px-2 py-0.5 text-[11px] font-bold text-red-900">
                <BellRing className="h-3 w-3" aria-hidden="true" />
                <span>{activeAlerts.length} Trend Deviation Alert{activeAlerts.length > 1 ? "s" : ""}</span>
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-slate-600">
            {config.label} · Target range {config.normalRange} · {stats.count} readings
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div role="tablist" aria-label="Health metric categories" className="flex flex-wrap gap-1.5">
            {Object.values(METRIC_CONFIG).map((item) => (
              <button
                key={item.key}
                type="button"
                role="tab"
                aria-selected={activeMetric === item.key}
                onClick={() => {
                  setActiveMetric(item.key);
                  setFormMessage("");
                }}
                className={`rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                  activeMetric === item.key
                    ? "bg-teal-800 text-white"
                    : "border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setWindowDays((curr) => (curr === 30 ? 0 : 30))}
            className="min-h-[34px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            {windowDays === 30 ? "Show All" : "Last 30 Days"}
          </button>

          <button
            type="button"
            onClick={() => setFormOpen((open) => !open)}
            className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-teal-800 bg-teal-50 px-3 py-1.5 text-xs font-bold text-teal-900 hover:bg-teal-100"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Log Reading</span>
          </button>
        </div>
      </div>

      {formOpen && (
        <form
          onSubmit={handleAddReading}
          className="mt-4 grid gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3.5 sm:grid-cols-4"
        >
          <label className="block text-xs font-semibold text-slate-700">
            Date
            <input
              type="date"
              required
              value={recordedAt}
              onChange={(e) => setRecordedAt(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
            />
          </label>

          <label className="block text-xs font-semibold text-slate-700">
            {activeMetric === "bp" ? "Systolic (mmHg)" : `${config.label} (${config.unit})`}
            <input
              type="number"
              required
              step={activeMetric === "bp" ? "1" : "0.1"}
              min="1"
              max={activeMetric === "spo2" ? "100" : "400"}
              placeholder={activeMetric === "bp" ? "120" : activeMetric === "glucose" ? "98" : "74"}
              value={primaryInput}
              onChange={(e) => setPrimaryInput(e.target.value)}
              className="tabular-nums mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
            />
          </label>

          {activeMetric === "bp" && (
            <label className="block text-xs font-semibold text-slate-700">
              Diastolic (mmHg)
              <input
                type="number"
                required
                step="1"
                min="1"
                max="200"
                placeholder="80"
                value={secondaryInput}
                onChange={(e) => setSecondaryInput(e.target.value)}
                className="tabular-nums mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
              />
            </label>
          )}

          <div className="flex items-end gap-2">
            <button
              type="submit"
              className="min-h-[38px] rounded-lg bg-teal-800 px-4 py-1.5 text-xs font-bold text-white hover:bg-teal-900"
            >
              Save Reading
            </button>
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {formMessage && (
        <p role="status" className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-900">
          {formMessage}
        </p>
      )}

      {activeAlerts.length > 0 && (
        <div
          role="alert"
          aria-live="assertive"
          className="mt-4 space-y-2"
        >
          {activeAlerts.map((alert) => {
            const isHigh = alert.severity === "high";
            const TrendIcon = alert.direction === "low" ? TrendingDown : TrendingUp;
            return (
              <div
                key={alert.id}
                className={`flex flex-wrap items-start justify-between gap-3 rounded-xl border p-3.5 text-xs ${
                  isHigh
                    ? "border-red-300 bg-red-50 text-red-950"
                    : "border-amber-300 bg-amber-50 text-amber-950"
                }`}
              >
                <div className="flex items-start gap-2.5">
                  <AlertTriangle
                    className={`mt-0.5 h-4 w-4 shrink-0 ${isHigh ? "text-red-700" : "text-amber-700"}`}
                    aria-hidden="true"
                  />
                  <div>
                    <p className="flex flex-wrap items-center gap-2 font-extrabold uppercase tracking-wide">
                      <span>Automated {alert.label} Deviation Alert</span>
                      <span className="inline-flex items-center gap-1 rounded bg-white/80 px-2 py-0.5 text-[11px]">
                        <TrendIcon className="h-3 w-3" aria-hidden="true" />
                        <span>{alert.deltaLabel} ({alert.percentDiff}%)</span>
                      </span>
                    </p>
                    <p className="mt-1 text-xs font-medium">{alert.message}</p>
                    <div className="mt-2 flex flex-wrap items-center gap-3">
                      {activeMetric !== alert.metricKey && (
                        <button
                          type="button"
                          onClick={() => setActiveMetric(alert.metricKey)}
                          className="font-bold underline"
                        >
                          View {alert.label} Trend
                        </button>
                      )}
                      <Link href="/consult" className="font-bold underline">
                        Book Teleconsult
                      </Link>
                      <Link href="/sos" className="font-bold underline">
                        Emergency SOS Guidance
                      </Link>
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => dismissAlert(alert.id)}
                  aria-label={`Dismiss ${alert.label} deviation alert`}
                  className="rounded p-1 hover:bg-black/5"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      <div className="mt-4 grid gap-3 sm:grid-cols-3">
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Latest Reading</p>
          <p className="tabular-nums mt-1 text-lg font-extrabold text-slate-950">{stats.latestLabel}</p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">30-Day Average</p>
          <p className="tabular-nums mt-1 text-lg font-extrabold text-slate-950">{stats.averageLabel}</p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Recent Change</p>
          <p className="tabular-nums mt-1 text-sm font-bold text-teal-900">{stats.deltaLabel}</p>
        </div>
      </div>

      <div className="mt-4 h-64 w-full" data-testid="health-metrics-chart">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={chartData} margin={{ top: 12, right: 16, left: 0, bottom: 4 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
            <XAxis dataKey="label" tick={{ fontSize: 12, fill: "#475569" }} />
            <YAxis tick={{ fontSize: 12, fill: "#475569" }} domain={["auto", "auto"]} />
            <Tooltip
              contentStyle={{
                backgroundColor: "#ffffff",
                borderColor: "#cbd5e1",
                borderRadius: "0.5rem",
                fontSize: "12px",
              }}
            />
            <Legend wrapperStyle={{ fontSize: "12px" }} />
            {targetLines.map((target) => (
              <ReferenceLine
                key={target.label}
                y={target.y}
                stroke={target.color}
                strokeDasharray="4 4"
                strokeOpacity={0.55}
              />
            ))}
            {config.series.map((series) => (
              <Line
                key={series.dataKey}
                type="monotone"
                dataKey={series.dataKey}
                name={series.name}
                stroke={series.color}
                strokeWidth={2.5}
                dot={{ r: 4, strokeWidth: 2, fill: "#ffffff" }}
                activeDot={{ r: 6 }}
                isAnimationActive={false}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </section>
  );
}
