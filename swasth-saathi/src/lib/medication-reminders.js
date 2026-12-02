export const MEDICATION_REMINDERS_STORAGE_KEY = "swasth_medication_reminders";
export const MEDICATION_NOTIFICATION_LOG_KEY = "swasth_medication_notif_log";
export const MEDICATION_TAKEN_LOG_KEY = "swasth_medication_taken_log";

export const MEAL_TIMING_OPTIONS = [
  { id: "after_meal", label: "After Meal" },
  { id: "before_meal", label: "Before Meal" },
  { id: "with_water", label: "With Water" },
  { id: "bedtime", label: "At Bedtime" },
  { id: "anytime", label: "Anytime" },
];

export function normalizeIntakeTime(value) {
  const clean = String(value || "").trim();
  const match = clean.match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  if (!match) return "";
  const hh = match[1].padStart(2, "0");
  const mm = match[2].padStart(2, "0");
  return `${hh}:${mm}`;
}

export function formatIntakeTime12h(hhmm) {
  const norm = normalizeIntakeTime(hhmm);
  if (!norm) return String(hhmm || "");
  const [hStr, mStr] = norm.split(":");
  const h = Number(hStr);
  const period = h >= 12 ? "PM" : "AM";
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  return `${hour12}:${mStr} ${period}`;
}

export function sanitizeMedicationReminder(input) {
  if (!input || typeof input !== "object") return null;
  const medicineName = String(input.medicineName || input.name || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  if (!medicineName) return null;

  const rawTimes = Array.isArray(input.intakeTimes)
    ? input.intakeTimes
    : input.time
      ? [input.time]
      : [];
  const intakeTimes = Array.from(
    new Set(rawTimes.map(normalizeIntakeTime).filter(Boolean)),
  ).sort().slice(0, 6);

  if (intakeTimes.length === 0) return null;

  const validMeal = MEAL_TIMING_OPTIONS.some((m) => m.id === input.mealTiming)
    ? input.mealTiming
    : "after_meal";

  const dosage = String(input.dosage || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);

  const notes = String(input.notes || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);

  const parsedDate = input.createdAt ? new Date(input.createdAt) : new Date();
  const createdAt = Number.isNaN(parsedDate.getTime())
    ? new Date().toISOString()
    : parsedDate.toISOString();

  const id =
    typeof input.id === "string" && input.id.trim()
      ? input.id.trim().slice(0, 80)
      : `med-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

  return {
    id,
    medicineName,
    dosage: dosage || "1 dose",
    intakeTimes,
    mealTiming: validMeal,
    notes,
    pushEnabled: input.pushEnabled !== false,
    active: input.active !== false,
    createdAt,
  };
}

export function sanitizeMedicationReminderList(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const cleaned = [];
  for (const item of list) {
    const med = sanitizeMedicationReminder(item);
    if (!med || seen.has(med.id)) continue;
    seen.add(med.id);
    cleaned.push(med);
    if (cleaned.length >= 30) break;
  }
  return cleaned;
}

export function mergeMedicationReminders(existingList, newEntry) {
  const sanitized = sanitizeMedicationReminder(newEntry);
  const current = sanitizeMedicationReminderList(existingList);
  if (!sanitized) return current;
  return sanitizeMedicationReminderList([sanitized, ...current.filter((m) => m.id !== sanitized.id)]);
}

export function getNextIntakeOccurrence(reminder, now = new Date()) {
  const med = sanitizeMedicationReminder(reminder);
  if (!med) return null;

  const candidates = [];
  for (const hhmm of med.intakeTimes) {
    const [hh, mm] = hhmm.split(":").map(Number);
    const todaySlot = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      hh,
      mm,
      0,
      0,
    );
    if (todaySlot.getTime() >= now.getTime() - 59_000) {
      candidates.push({ time: hhmm, nextDate: todaySlot });
    } else {
      const tomorrowSlot = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() + 1,
        hh,
        mm,
        0,
        0,
      );
      candidates.push({ time: hhmm, nextDate: tomorrowSlot });
    }
  }

  candidates.sort((a, b) => a.nextDate.getTime() - b.nextDate.getTime());
  const next = candidates[0];
  const diffMin = Math.round((next.nextDate.getTime() - now.getTime()) / 60_000);

  let countdownLabel;
  if (diffMin <= 0) {
    countdownLabel = "Due now";
  } else if (diffMin < 60) {
    countdownLabel = `In ${diffMin} min`;
  } else {
    const h = Math.floor(diffMin / 60);
    const rem = diffMin % 60;
    countdownLabel = rem > 0 ? `In ${h}h ${rem}m` : `In ${h} hr`;
  }

  return {
    time: next.time,
    label: formatIntakeTime12h(next.time),
    nextDate: next.nextDate,
    minutesUntil: Math.max(0, diffMin),
    countdownLabel,
  };
}

export function getLocalDateKey(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function findDueMedicationReminders(reminders, now = new Date(), alreadyNotifiedMap = {}) {
  const list = sanitizeMedicationReminderList(reminders);
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const currentTime = `${hh}:${mm}`;
  const dateKey = getLocalDateKey(now);
  const due = [];

  for (const med of list) {
    if (!med.active || !med.pushEnabled) continue;
    if (!med.intakeTimes.includes(currentTime)) continue;
    const slotKey = `${med.id}__${dateKey}_${currentTime}`;
    if (alreadyNotifiedMap && alreadyNotifiedMap[slotKey]) continue;
    due.push({
      reminder: med,
      time: currentTime,
      time12h: formatIntakeTime12h(currentTime),
      slotKey,
    });
  }
  return due;
}

export const MEDICATION_DOSE_STATUS_KEY = "swasth_medication_dose_status_v1";

export function makeDoseSlotKey(dateIso, medId, hhmm) {
  return `${String(dateIso || "").slice(0, 10)}__${String(medId || "").trim()}__${normalizeIntakeTime(hhmm) || String(hhmm || "")}`;
}

export function sanitizeDoseStatusMap(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  const entries = Object.entries(input);
  const out = {};
  for (let i = Math.max(0, entries.length - 500); i < entries.length; i += 1) {
    const [k, v] = entries[i];
    if (typeof k !== "string" || !k.includes("__")) continue;
    if (v === "taken" || v === "missed" || v === "pending") {
      out[k.slice(0, 140)] = v;
    }
  }
  return out;
}

export function getWeekDays(anchorDate = new Date(), weekOffset = 0) {
  const base = new Date(
    anchorDate.getFullYear(),
    anchorDate.getMonth(),
    anchorDate.getDate() + Number(weekOffset || 0) * 7,
    12,
    0,
    0,
    0,
  );
  // Monday-start week (Mon=0 .. Sun=6)
  const dayIndexFromMonday = (base.getDay() + 6) % 7;
  const monday = new Date(base);
  monday.setDate(base.getDate() - dayIndexFromMonday);

  const todayIso = getLocalDateKey(anchorDate);
  const days = [];
  for (let i = 0; i < 7; i += 1) {
    const d = new Date(monday);
    d.setDate(monday.getDate() + i);
    const dateIso = getLocalDateKey(d);
    days.push({
      dateIso,
      dayShort: d.toLocaleDateString("en-US", { weekday: "short" }),
      dayNum: d.getDate(),
      monthShort: d.toLocaleDateString("en-US", { month: "short" }),
      isToday: dateIso === todayIso,
      isPast: dateIso < todayIso,
      isFuture: dateIso > todayIso,
    });
  }
  return days;
}

export function buildWeeklyMedicationMatrix(
  reminders,
  weekDays,
  doseStatusMap = {},
  takenTodayMap = {},
) {
  const meds = sanitizeMedicationReminderList(reminders);
  const statusMap = sanitizeDoseStatusMap(doseStatusMap);
  const days = Array.isArray(weekDays) ? weekDays : [];

  return days.map((day) => {
    const doses = [];
    for (const med of meds) {
      if (!med.active) continue;
      for (const hhmm of med.intakeTimes) {
        const slotKey = makeDoseSlotKey(day.dateIso, med.id, hhmm);
        let status = statusMap[slotKey] || "pending";
        if (status === "pending" && day.isToday && takenTodayMap?.[med.id]) {
          status = "taken";
        }
        doses.push({
          slotKey,
          medId: med.id,
          medicineName: med.medicineName,
          dosage: med.dosage,
          mealTiming: med.mealTiming,
          time: hhmm,
          time12h: formatIntakeTime12h(hhmm),
          status,
        });
      }
    }
    doses.sort((a, b) => a.time.localeCompare(b.time) || a.medicineName.localeCompare(b.medicineName));
    return {
      ...day,
      doses,
    };
  });
}

export function computeWeeklyAdherenceStats(weekMatrix) {
  const matrix = Array.isArray(weekMatrix) ? weekMatrix : [];
  let totalScheduled = 0;
  let takenCount = 0;
  let missedCount = 0;
  let pendingCount = 0;

  for (const day of matrix) {
    for (const dose of day.doses || []) {
      totalScheduled += 1;
      if (dose.status === "taken") takenCount += 1;
      else if (dose.status === "missed") missedCount += 1;
      else pendingCount += 1;
    }
  }

  const loggedCount = takenCount + missedCount;
  const adherencePercent = loggedCount > 0 ? Math.round((takenCount / loggedCount) * 100) : null;
  return {
    totalScheduled,
    takenCount,
    missedCount,
    pendingCount,
    loggedCount,
    adherencePercent,
  };
}

