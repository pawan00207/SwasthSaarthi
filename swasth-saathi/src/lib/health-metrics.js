export const HEALTH_METRICS_STORAGE_KEY = "swasth_health_metrics_v1";

export const METRIC_CONFIG = {
  bp: {
    key: "bp",
    label: "Blood Pressure",
    unit: "mmHg",
    series: [
      { dataKey: "systolic", name: "Systolic", color: "#0f766e" },
      { dataKey: "diastolic", name: "Diastolic", color: "#0369a1" },
    ],
    normalRange: "90-120 / 60-80 mmHg",
  },
  hr: {
    key: "hr",
    label: "Heart Rate",
    unit: "bpm",
    series: [{ dataKey: "value", name: "Heart Rate", color: "#b91c1c" }],
    normalRange: "60-100 bpm",
  },
  glucose: {
    key: "glucose",
    label: "Blood Glucose",
    unit: "mg/dL",
    series: [{ dataKey: "value", name: "Fasting Glucose", color: "#0f766e" }],
    normalRange: "70-110 mg/dL",
  },
  spo2: {
    key: "spo2",
    label: "SpO2 Oxygen",
    unit: "%",
    series: [{ dataKey: "value", name: "SpO2", color: "#0369a1" }],
    normalRange: "95-100%",
  },
};

export const INITIAL_HEALTH_METRICS = {
  bp: [
    { id: "bp-0", recordedAt: "2026-10-29", label: "Oct 29", systolic: 132, diastolic: 86 },
    { id: "bp-1", recordedAt: "2026-11-02", label: "Nov 02", systolic: 128, diastolic: 84 },
    { id: "bp-1b", recordedAt: "2026-11-05", label: "Nov 05", systolic: 126, diastolic: 83 },
    { id: "bp-2", recordedAt: "2026-11-07", label: "Nov 07", systolic: 124, diastolic: 82 },
    { id: "bp-3", recordedAt: "2026-11-12", label: "Nov 12", systolic: 122, diastolic: 80 },
    { id: "bp-4", recordedAt: "2026-11-17", label: "Nov 17", systolic: 120, diastolic: 79 },
    { id: "bp-5", recordedAt: "2026-11-22", label: "Nov 22", systolic: 118, diastolic: 78 },
    { id: "bp-6", recordedAt: "2026-11-25", label: "Nov 25", systolic: 119, diastolic: 78 },
    { id: "bp-7", recordedAt: "2026-11-27", label: "Nov 27", systolic: 117, diastolic: 77 },
  ],
  hr: [
    { id: "hr-0", recordedAt: "2026-10-29", label: "Oct 29", value: 80 },
    { id: "hr-1", recordedAt: "2026-11-02", label: "Nov 02", value: 78 },
    { id: "hr-2", recordedAt: "2026-11-07", label: "Nov 07", value: 76 },
    { id: "hr-3", recordedAt: "2026-11-12", label: "Nov 12", value: 74 },
    { id: "hr-4", recordedAt: "2026-11-17", label: "Nov 17", value: 75 },
    { id: "hr-5", recordedAt: "2026-11-22", label: "Nov 22", value: 72 },
    { id: "hr-6", recordedAt: "2026-11-25", label: "Nov 25", value: 73 },
    { id: "hr-7", recordedAt: "2026-11-27", label: "Nov 27", value: 71 },
  ],
  glucose: [
    { id: "gl-0", recordedAt: "2026-10-29", label: "Oct 29", value: 118 },
    { id: "gl-1", recordedAt: "2026-11-02", label: "Nov 02", value: 114 },
    { id: "gl-1b", recordedAt: "2026-11-05", label: "Nov 05", value: 112 },
    { id: "gl-2", recordedAt: "2026-11-07", label: "Nov 07", value: 109 },
    { id: "gl-3", recordedAt: "2026-11-12", label: "Nov 12", value: 106 },
    { id: "gl-4", recordedAt: "2026-11-17", label: "Nov 17", value: 104 },
    { id: "gl-5", recordedAt: "2026-11-22", label: "Nov 22", value: 101 },
    { id: "gl-6", recordedAt: "2026-11-25", label: "Nov 25", value: 99 },
    { id: "gl-7", recordedAt: "2026-11-27", label: "Nov 27", value: 97 },
  ],
  spo2: [
    { id: "sp-0", recordedAt: "2026-10-29", label: "Oct 29", value: 97 },
    { id: "sp-1", recordedAt: "2026-11-02", label: "Nov 02", value: 97 },
    { id: "sp-2", recordedAt: "2026-11-07", label: "Nov 07", value: 98 },
    { id: "sp-3", recordedAt: "2026-11-12", label: "Nov 12", value: 98 },
    { id: "sp-4", recordedAt: "2026-11-17", label: "Nov 17", value: 99 },
    { id: "sp-5", recordedAt: "2026-11-22", label: "Nov 22", value: 98 },
    { id: "sp-6", recordedAt: "2026-11-25", label: "Nov 25", value: 99 },
    { id: "sp-7", recordedAt: "2026-11-27", label: "Nov 27", value: 99 },
  ],
};

export function formatShortMetricDate(dateIso) {
  const d = new Date(`${String(dateIso).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return String(dateIso);
  return d.toLocaleDateString("en-US", { month: "short", day: "2-digit", timeZone: "UTC" });
}

export function sortMetricEntries(entries) {
  return [...(Array.isArray(entries) ? entries : [])].sort((a, b) =>
    String(a.recordedAt).localeCompare(String(b.recordedAt)),
  );
}

export function filterEntriesWithinDays(entries, days = 30, referenceDate = new Date()) {
  const sorted = sortMetricEntries(entries);
  if (!sorted.length || !Number.isFinite(Number(days)) || Number(days) <= 0) return sorted;

  const refMs = referenceDate instanceof Date
    ? referenceDate.getTime()
    : Date.parse(String(referenceDate || ""));
  const anchorMs = Number.isFinite(refMs) ? refMs : Date.now();
  const latestDataMs = Date.parse(`${String(sorted[sorted.length - 1].recordedAt).slice(0, 10)}T23:59:59Z`);
  const effectiveAnchorMs = Number.isFinite(latestDataMs) && latestDataMs > anchorMs ? latestDataMs : anchorMs;
  const cutoffMs = effectiveAnchorMs - Number(days) * 24 * 60 * 60 * 1000;

  return sorted.filter((entry) => {
    const t = Date.parse(`${String(entry.recordedAt).slice(0, 10)}T00:00:00Z`);
    return Number.isFinite(t) ? t >= cutoffMs : true;
  });
}

export function computeMetricStats(metricKey, entries) {
  const sorted = sortMetricEntries(entries);
  if (!sorted.length) {
    return { latestLabel: "—", averageLabel: "—", deltaLabel: "No readings", count: 0 };
  }
  const latest = sorted[sorted.length - 1];
  const prev = sorted.length > 1 ? sorted[sorted.length - 2] : null;

  if (metricKey === "bp") {
    const avgSys = Math.round(sorted.reduce((sum, r) => sum + Number(r.systolic || 0), 0) / sorted.length);
    const avgDia = Math.round(sorted.reduce((sum, r) => sum + Number(r.diastolic || 0), 0) / sorted.length);
    const sysDelta = prev ? Number(latest.systolic) - Number(prev.systolic) : 0;
    return {
      latestLabel: `${latest.systolic}/${latest.diastolic} mmHg`,
      averageLabel: `${avgSys}/${avgDia} mmHg`,
      deltaLabel: prev ? `${sysDelta > 0 ? "+" : ""}${sysDelta} mmHg vs prior` : "Baseline reading",
      count: sorted.length,
    };
  }

  const unit = METRIC_CONFIG[metricKey]?.unit || "";
  const avg = Number((sorted.reduce((sum, r) => sum + Number(r.value || 0), 0) / sorted.length).toFixed(1));
  const delta = prev ? Number((Number(latest.value) - Number(prev.value)).toFixed(1)) : 0;
  return {
    latestLabel: `${latest.value} ${unit}`.trim(),
    averageLabel: `${avg} ${unit}`.trim(),
    deltaLabel: prev ? `${delta > 0 ? "+" : ""}${delta} ${unit} vs prior` : "Baseline reading",
    count: sorted.length,
  };
}

export const HEALTH_METRICS_DISMISSED_DEVIATION_KEY = "swasth_dismissed_vital_deviations_v1";

export function detectMetricDeviations(metricsByType, referenceDate = new Date()) {
  if (!metricsByType || typeof metricsByType !== "object") return [];
  const alerts = [];

  // 1. Blood Pressure 30-day deviation check
  const bpWindow = filterEntriesWithinDays(metricsByType.bp || [], 30, referenceDate);
  if (bpWindow.length >= 2) {
    const latest = bpWindow[bpWindow.length - 1];
    const prior = bpWindow.slice(0, -1);
    const histSysAvg = Math.round(
      prior.reduce((sum, r) => sum + Number(r.systolic || 0), 0) / prior.length,
    );
    const histDiaAvg = Math.round(
      prior.reduce((sum, r) => sum + Number(r.diastolic || 0), 0) / prior.length,
    );
    const sys = Number(latest.systolic || 0);
    const dia = Number(latest.diastolic || 0);
    const sysDiff = sys - histSysAvg;
    const diaDiff = dia - histDiaAvg;
    const sysPct = histSysAvg > 0 ? Math.abs(sysDiff) / histSysAvg : 0;
    const diaPct = histDiaAvg > 0 ? Math.abs(diaDiff) / histDiaAvg : 0;

    if (
      Math.abs(sysDiff) >= 15 ||
      Math.abs(diaDiff) >= 10 ||
      sysPct >= 0.12 ||
      diaPct >= 0.12
    ) {
      const primaryPct = Math.round(Math.max(sysPct, diaPct) * 100);
      const isElevated = Math.abs(sysDiff) >= Math.abs(diaDiff) ? sysDiff >= 0 : diaDiff >= 0;
      const severity =
        sys >= 145 || sys <= 85 || dia >= 95 || dia <= 55 || Math.abs(sysDiff) >= 22
          ? "high"
          : "moderate";
      const sysSign = sysDiff > 0 ? `+${sysDiff}` : `${sysDiff}`;
      const diaSign = diaDiff > 0 ? `+${diaDiff}` : `${diaDiff}`;

      alerts.push({
        id: `bp-${latest.id || latest.recordedAt}-${sys}-${dia}`,
        metricKey: "bp",
        label: "Blood Pressure",
        severity,
        direction: isElevated ? "elevated" : "low",
        latestValueLabel: `${sys}/${dia} mmHg`,
        baselineLabel: `${histSysAvg}/${histDiaAvg} mmHg`,
        deltaLabel: `${sysSign}/${diaSign} mmHg vs 30-day avg`,
        percentDiff: primaryPct,
        recordedAt: latest.recordedAt,
        message: `Latest blood pressure (${sys}/${dia} mmHg) deviates by ${sysSign}/${diaSign} mmHg (${primaryPct}%) from your 30-day historical average (${histSysAvg}/${histDiaAvg} mmHg).`,
      });
    }
  }

  // 2. Blood Glucose 30-day deviation check
  const glucoseWindow = filterEntriesWithinDays(metricsByType.glucose || [], 30, referenceDate);
  if (glucoseWindow.length >= 2) {
    const latest = glucoseWindow[glucoseWindow.length - 1];
    const prior = glucoseWindow.slice(0, -1);
    const histAvg = Number(
      (prior.reduce((sum, r) => sum + Number(r.value || 0), 0) / prior.length).toFixed(1),
    );
    const val = Number(latest.value || 0);
    const diff = Number((val - histAvg).toFixed(1));
    const pct = histAvg > 0 ? Math.abs(diff) / histAvg : 0;

    if (Math.abs(diff) >= 25 || pct >= 0.2 || val < 70 || val >= 180) {
      const percentDiff = Math.round(pct * 100);
      const isElevated = diff >= 0;
      const severity =
        val >= 180 || val < 70 || Math.abs(diff) >= 40 ? "high" : "moderate";
      const diffSign = diff > 0 ? `+${diff}` : `${diff}`;

      alerts.push({
        id: `glucose-${latest.id || latest.recordedAt}-${val}`,
        metricKey: "glucose",
        label: "Blood Glucose",
        severity,
        direction: isElevated ? "elevated" : "low",
        latestValueLabel: `${val} mg/dL`,
        baselineLabel: `${histAvg} mg/dL`,
        deltaLabel: `${diffSign} mg/dL vs 30-day avg`,
        percentDiff,
        recordedAt: latest.recordedAt,
        message: `Latest blood glucose (${val} mg/dL) deviates by ${diffSign} mg/dL (${percentDiff}%) from your 30-day historical average (${histAvg} mg/dL).`,
      });
    }
  }

  return alerts;
}

