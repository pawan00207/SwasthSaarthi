"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  Pill,
  X,
} from "lucide-react";
import {
  MEDICATION_DOSE_STATUS_KEY,
  MEDICATION_REMINDERS_STORAGE_KEY,
  MEDICATION_TAKEN_LOG_KEY,
  buildWeeklyMedicationMatrix,
  computeWeeklyAdherenceStats,
  getLocalDateKey,
  getWeekDays,
  sanitizeDoseStatusMap,
  sanitizeMedicationReminderList,
} from "../lib/medication-reminders";

const EMPTY_LIST = [];
const EMPTY_OBJ = {};

export default function MedicationWeeklyCalendar({
  initialReminders = EMPTY_LIST,
  initialDoseLog = EMPTY_OBJ,
  accessToken = "",
  isSignedIn = false,
}) {
  const [reminders, setReminders] = useState([]);
  const [doseStatusMap, setDoseStatusMap] = useState({});
  const [takenTodayMap, setTakenTodayMap] = useState({});
  const [weekOffset, setWeekOffset] = useState(0);

  const initialRemindersKey = Array.isArray(initialReminders) ? JSON.stringify(initialReminders) : "";
  const initialDoseLogKey =
    initialDoseLog && typeof initialDoseLog === "object" ? JSON.stringify(initialDoseLog) : "";

  const loadFromStorage = useCallback(() => {
    let localMeds = [];
    try {
      const rawMeds = JSON.parse(localStorage.getItem(MEDICATION_REMINDERS_STORAGE_KEY) || "[]");
      localMeds = sanitizeMedicationReminderList(rawMeds);
    } catch {
      localMeds = [];
    }
    const mergedMeds = sanitizeMedicationReminderList([
      ...(Array.isArray(initialReminders) ? initialReminders : []),
      ...localMeds,
    ]);
    setReminders(mergedMeds);

    let localStatus = {};
    try {
      localStatus = sanitizeDoseStatusMap(
        JSON.parse(localStorage.getItem(MEDICATION_DOSE_STATUS_KEY) || "{}"),
      );
    } catch {
      localStatus = {};
    }
    const mergedStatus = {
      ...sanitizeDoseStatusMap(initialDoseLog),
      ...localStatus,
    };
    setDoseStatusMap(mergedStatus);

    try {
      const todayKey = getLocalDateKey(new Date());
      const takenRaw = JSON.parse(localStorage.getItem(MEDICATION_TAKEN_LOG_KEY) || "{}");
      setTakenTodayMap(takenRaw?.[todayKey] || {});
    } catch {
      setTakenTodayMap({});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialRemindersKey, initialDoseLogKey]);

  useEffect(() => {
    loadFromStorage();
    const handleUpdate = () => loadFromStorage();
    window.addEventListener("swasth:medications-updated", handleUpdate);
    window.addEventListener("storage", handleUpdate);
    return () => {
      window.removeEventListener("swasth:medications-updated", handleUpdate);
      window.removeEventListener("storage", handleUpdate);
    };
  }, [loadFromStorage]);

  const weekDays = useMemo(() => getWeekDays(new Date(), weekOffset), [weekOffset]);
  const weekMatrix = useMemo(
    () => buildWeeklyMedicationMatrix(reminders, weekDays, doseStatusMap, takenTodayMap),
    [reminders, weekDays, doseStatusMap, takenTodayMap],
  );
  const adherence = useMemo(() => computeWeeklyAdherenceStats(weekMatrix), [weekMatrix]);

  const weekRangeLabel = useMemo(() => {
    if (!weekDays.length) return "";
    const first = weekDays[0];
    const last = weekDays[weekDays.length - 1];
    return `${first.monthShort} ${first.dayNum} – ${last.monthShort} ${last.dayNum}`;
  }, [weekDays]);

  async function setDoseStatus(day, dose, nextStatus) {
    const resolvedStatus = dose.status === nextStatus ? "pending" : nextStatus;
    const nextMap = {
      ...doseStatusMap,
      [dose.slotKey]: resolvedStatus,
    };
    setDoseStatusMap(nextMap);

    try {
      localStorage.setItem(MEDICATION_DOSE_STATUS_KEY, JSON.stringify(nextMap));
      if (day.isToday) {
        const todayKey = getLocalDateKey(new Date());
        const prevAll = JSON.parse(localStorage.getItem(MEDICATION_TAKEN_LOG_KEY) || "{}");
        const nextToday = { ...(prevAll[todayKey] || {}) };
        if (resolvedStatus === "taken") {
          nextToday[dose.medId] = true;
        } else {
          delete nextToday[dose.medId];
        }
        setTakenTodayMap(nextToday);
        localStorage.setItem(
          MEDICATION_TAKEN_LOG_KEY,
          JSON.stringify({ ...prevAll, [todayKey]: nextToday }),
        );
      }
      window.dispatchEvent(new Event("swasth:medications-updated"));
    } catch {
      // Ignore storage errors
    }

    if (isSignedIn && accessToken) {
      await fetch("/api/profile", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ medicationDoseLog: nextMap }),
      }).catch(() => {});
    }
  }

  return (
    <section
      aria-label="Weekly medication schedule calendar"
      className="rounded-xl border border-slate-200 bg-white p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-4">
        <div>
          <h2 className="flex items-center gap-2 text-base font-bold text-slate-950">
            <CalendarDays className="h-4 w-4 text-teal-800" aria-hidden="true" />
            <span>Weekly Medication Adherence Calendar</span>
          </h2>
          <p className="mt-0.5 text-xs text-slate-600">
            Overlays your scheduled daily medication intake times across the week. Mark individual doses taken or missed directly below.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setWeekOffset((w) => w - 1)}
            aria-label="Previous week"
            className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Prev</span>
          </button>

          <button
            type="button"
            onClick={() => setWeekOffset(0)}
            className={`min-h-[34px] rounded-lg border px-3 py-1 text-xs font-bold ${
              weekOffset === 0
                ? "border-teal-800 bg-teal-50 text-teal-900"
                : "border-slate-300 bg-white text-slate-800 hover:bg-slate-50"
            }`}
          >
            {weekRangeLabel} {weekOffset === 0 ? "(This Week)" : ""}
          </button>

          <button
            type="button"
            onClick={() => setWeekOffset((w) => w + 1)}
            aria-label="Next week"
            className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <span>Next</span>
            <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Weekly Adherence Summary Strip */}
      <div className="mt-4 grid gap-3 sm:grid-cols-4">
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Weekly Adherence</p>
          <p className="tabular-nums mt-0.5 text-lg font-extrabold text-slate-950">
            {adherence.adherencePercent !== null ? `${adherence.adherencePercent}%` : "—"}
          </p>
        </div>
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-emerald-800">Taken Doses</p>
          <p className="tabular-nums mt-0.5 text-lg font-extrabold text-emerald-950">{adherence.takenCount}</p>
        </div>
        <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-red-800">Missed Doses</p>
          <p className="tabular-nums mt-0.5 text-lg font-extrabold text-red-950">{adherence.missedCount}</p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Scheduled / Pending</p>
          <p className="tabular-nums mt-0.5 text-lg font-extrabold text-slate-950">
            {adherence.pendingCount} <span className="text-xs font-semibold text-slate-500">/ {adherence.totalScheduled}</span>
          </p>
        </div>
      </div>

      {reminders.length === 0 ? (
        <div className="mt-4 rounded-lg border border-dashed border-slate-300 bg-slate-50 p-5 text-center text-xs text-slate-600">
          <Pill className="mx-auto mb-2 h-5 w-5 text-teal-800" aria-hidden="true" />
          <p className="font-semibold text-slate-800">No medication schedules to overlay yet.</p>
          <p className="mt-1">
            Add a prescribed medicine in the Medication Reminder Scheduler above to populate your 7-day calendar.
          </p>
        </div>
      ) : (
        <div className="mt-4 overflow-x-auto pb-1">
          <div className="grid min-w-[840px] grid-cols-7 gap-2.5">
            {weekMatrix.map((day) => (
              <div
                key={day.dateIso}
                data-testid={`calendar-day-${day.dateIso}`}
                className={`flex flex-col rounded-xl border p-2.5 ${
                  day.isToday
                    ? "border-teal-700 bg-teal-50/40 ring-1 ring-teal-700/20"
                    : "border-slate-200 bg-slate-50/70"
                }`}
              >
                <div className="flex items-center justify-between border-b border-slate-200 pb-2">
                  <div>
                    <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      {day.dayShort}
                    </p>
                    <p className="tabular-nums text-sm font-extrabold text-slate-950">
                      {day.monthShort} {day.dayNum}
                    </p>
                  </div>
                  {day.isToday && (
                    <span className="rounded bg-teal-800 px-1.5 py-0.5 text-[10px] font-bold uppercase text-white">
                      Today
                    </span>
                  )}
                </div>

                <div className="mt-2.5 space-y-2">
                  {day.doses.map((dose) => {
                    const isTaken = dose.status === "taken";
                    const isMissed = dose.status === "missed";

                    return (
                      <div
                        key={dose.slotKey}
                        className={`rounded-lg border p-2 text-[11px] transition ${
                          isTaken
                            ? "border-emerald-300 bg-emerald-50"
                            : isMissed
                              ? "border-red-300 bg-red-50"
                              : "border-slate-200 bg-white"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-1">
                          <span className="font-bold text-slate-950 leading-tight">
                            {dose.medicineName}
                          </span>
                          <span className="tabular-nums shrink-0 font-semibold text-slate-600">
                            {dose.time12h}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[10px] text-slate-600">
                          {dose.dosage} ·{" "}
                          <span
                            className={`font-bold uppercase ${
                              isTaken
                                ? "text-emerald-800"
                                : isMissed
                                  ? "text-red-800"
                                  : "text-slate-500"
                            }`}
                          >
                            {dose.status}
                          </span>
                        </p>

                        <div className="mt-2 grid grid-cols-2 gap-1">
                          <button
                            type="button"
                            aria-pressed={isTaken}
                            aria-label={`Mark ${dose.medicineName} at ${dose.time12h} on ${day.monthShort} ${day.dayNum} as taken`}
                            onClick={() => setDoseStatus(day, dose, "taken")}
                            className={`inline-flex items-center justify-center gap-0.5 rounded border px-1.5 py-1 text-[10px] font-bold transition ${
                              isTaken
                                ? "border-emerald-700 bg-emerald-700 text-white"
                                : "border-slate-300 bg-white text-slate-700 hover:bg-emerald-50 hover:text-emerald-900"
                            }`}
                          >
                            <Check className="h-3 w-3" aria-hidden="true" />
                            <span>Taken</span>
                          </button>

                          <button
                            type="button"
                            aria-pressed={isMissed}
                            aria-label={`Mark ${dose.medicineName} at ${dose.time12h} on ${day.monthShort} ${day.dayNum} as missed`}
                            onClick={() => setDoseStatus(day, dose, "missed")}
                            className={`inline-flex items-center justify-center gap-0.5 rounded border px-1.5 py-1 text-[10px] font-bold transition ${
                              isMissed
                                ? "border-red-700 bg-red-700 text-white"
                                : "border-slate-300 bg-white text-slate-700 hover:bg-red-50 hover:text-red-900"
                            }`}
                          >
                            <X className="h-3 w-3" aria-hidden="true" />
                            <span>Missed</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
