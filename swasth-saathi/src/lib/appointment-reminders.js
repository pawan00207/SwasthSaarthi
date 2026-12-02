export function normalizeAppointmentDateMs(item) {
  if (!item) return null;
  if (item.startsAt || item.starts_at) {
    const ms = new Date(item.startsAt || item.starts_at).getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (item.date && item.time) {
    const ms = new Date(`${item.date}T${item.time}:00`).getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (item.date) {
    const ms = new Date(`${item.date}T09:00:00`).getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

export function extractUpcomingAppointments(appointments, nowMs = Date.now(), windowHours = 72) {
  if (!Array.isArray(appointments)) return [];
  const maxMs = nowMs + windowHours * 60 * 60 * 1000;
  const minGraceMs = nowMs - 15 * 60 * 1000;

  return appointments
    .filter((item) => {
      const status = String(item?.status || "confirmed").toLowerCase();
      if (status === "cancelled" || status === "completed") return false;
      const startsMs = normalizeAppointmentDateMs(item);
      if (startsMs == null) return false;
      return startsMs >= minGraceMs && startsMs <= maxMs;
    })
    .map((item) => {
      const startsMs = normalizeAppointmentDateMs(item);
      return {
        id: String(item.id || `${startsMs}`),
        doctorName: item.doctors?.name || item.doctorName || item.doctor || "Specialist Doctor",
        hospital: item.hospital || item.doctors?.hospital || "Swasth Saathi Partner Clinic",
        startsMs,
        startsIso: new Date(startsMs).toISOString(),
        status: item.status || "Confirmed",
        mode: item.mode || "in_person",
      };
    })
    .sort((a, b) => a.startsMs - b.startsMs);
}

export function formatReminderCountdown(startsMs, nowMs = Date.now()) {
  const diffMs = startsMs - nowMs;
  if (diffMs <= 0) return "Starting now";
  const mins = Math.round(diffMs / 60000);
  if (mins < 60) return `In ${mins} min`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) {
    return remMins > 0 ? `In ${hours}h ${remMins}m` : `In ${hours} hr`;
  }
  const days = Math.round(hours / 24);
  return days === 1 ? "Tomorrow" : `In ${days} days`;
}
