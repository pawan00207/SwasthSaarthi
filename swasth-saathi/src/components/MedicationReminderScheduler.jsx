"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlarmClock,
  Bell,
  BellRing,
  Check,
  CheckCircle2,
  Clock,
  Pill,
  Plus,
  Trash2,
} from "lucide-react";
import {
  MEAL_TIMING_OPTIONS,
  MEDICATION_DOSE_STATUS_KEY,
  MEDICATION_REMINDERS_STORAGE_KEY,
  MEDICATION_TAKEN_LOG_KEY,
  formatIntakeTime12h,
  getLocalDateKey,
  getNextIntakeOccurrence,
  makeDoseSlotKey,
  mergeMedicationReminders,
  normalizeIntakeTime,
  sanitizeMedicationReminderList,
} from "../lib/medication-reminders";

function readNotificationPermission() {
  if (typeof window === "undefined" || !("Notification" in window)) {
    return "unsupported";
  }
  return Notification.permission || "default";
}

function triggerBrowserPushNotification(med, labelText = "") {
  const title = `Medication Reminder: ${med.medicineName}`;
  const body = `${med.dosage}${labelText ? ` · ${labelText}` : ""} — Swasth Saathi Daily Schedule`;
  if (typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted") {
    try {
      new Notification(title, {
        body,
        icon: "/favicon.png",
        tag: `med-${med.id}`,
      });
    } catch {
      // Ignore environments that block Notification constructor directly
    }
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent("swasth:test-medication-push", {
        detail: {
          reminder: med,
          time12h: labelText || formatIntakeTime12h(med.intakeTimes?.[0] || "08:00"),
        },
      }),
    );
  }
}

const EMPTY_LIST = [];

export default function MedicationReminderScheduler({
  initialReminders = EMPTY_LIST,
  accessToken = "",
  isSignedIn = false,
  onRemindersUpdated,
}) {
  const [reminders, setReminders] = useState([]);
  const [takenTodayIds, setTakenTodayIds] = useState({});
  const [permission, setPermission] = useState("default");
  const [medicineName, setMedicineName] = useState("");
  const [dosage, setDosage] = useState("");
  const [intakeTimes, setIntakeTimes] = useState(["08:00"]);
  const [mealTiming, setMealTiming] = useState("after_meal");
  const [pushEnabled, setPushEnabled] = useState(true);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [nowTick, setNowTick] = useState(() => Date.now());

  const initialRemindersKey = Array.isArray(initialReminders) ? JSON.stringify(initialReminders) : "";

  useEffect(() => {
    setPermission(readNotificationPermission());

    let localList = [];
    try {
      const saved = JSON.parse(localStorage.getItem(MEDICATION_REMINDERS_STORAGE_KEY) || "[]");
      localList = sanitizeMedicationReminderList(saved);
    } catch {
      localList = [];
    }
    const merged = sanitizeMedicationReminderList([
      ...(Array.isArray(initialReminders) ? initialReminders : []),
      ...localList,
    ]);
    setReminders(merged);

    try {
      const todayKey = getLocalDateKey(new Date());
      const takenRaw = JSON.parse(localStorage.getItem(MEDICATION_TAKEN_LOG_KEY) || "{}");
      if (takenRaw && typeof takenRaw === "object" && takenRaw[todayKey]) {
        setTakenTodayIds(takenRaw[todayKey]);
      }
    } catch {
      // Ignore storage errors
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialRemindersKey]);

  useEffect(() => {
    const interval = setInterval(() => setNowTick(Date.now()), 30_000);
    const syncTaken = () => {
      try {
        const todayKey = getLocalDateKey(new Date());
        const takenRaw = JSON.parse(localStorage.getItem(MEDICATION_TAKEN_LOG_KEY) || "{}");
        setTakenTodayIds(takenRaw?.[todayKey] || {});
      } catch {
        // Ignore storage errors
      }
    };
    window.addEventListener("swasth:medications-updated", syncTaken);
    return () => {
      clearInterval(interval);
      window.removeEventListener("swasth:medications-updated", syncTaken);
    };
  }, []);

  function persistLocal(nextList) {
    try {
      localStorage.setItem(MEDICATION_REMINDERS_STORAGE_KEY, JSON.stringify(nextList));
      window.dispatchEvent(new Event("swasth:medications-updated"));
    } catch {
      // Ignore quota errors
    }
  }

  async function syncWithProfile(nextList, payloadOverride = null) {
    if (!isSignedIn || !accessToken) return;
    await fetch("/api/profile", {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify(payloadOverride || { medicationReminders: nextList }),
    }).catch(() => {});
  }

  async function requestPushPermission() {
    setErrorMsg("");
    setStatusMsg("");
    if (typeof window === "undefined" || !("Notification" in window)) {
      setPermission("unsupported");
      setStatusMsg("Browser desktop notifications are unavailable here; in-app push alerts remain active.");
      return;
    }
    try {
      const result = await Notification.requestPermission();
      setPermission(result);
      if (result === "granted") {
        setStatusMsg("Daily push notifications enabled for prescribed medicine times.");
      } else if (result === "denied") {
        setStatusMsg("Browser push blocked in site settings; in-app reminder banners will still alert you.");
      }
    } catch {
      setStatusMsg("In-app push reminder alerts active.");
    }
  }

  function addTimeSlot() {
    if (intakeTimes.length >= 4) return;
    const defaults = ["08:00", "14:00", "20:00", "22:00"];
    const nextSlot = defaults.find((d) => !intakeTimes.includes(d)) || "20:00";
    setIntakeTimes((curr) => [...curr, nextSlot]);
  }

  function updateTimeSlot(idx, val) {
    setIntakeTimes((curr) => curr.map((item, i) => (i === idx ? val : item)));
  }

  function removeTimeSlot(idx) {
    if (intakeTimes.length <= 1) return;
    setIntakeTimes((curr) => curr.filter((_, i) => i !== idx));
  }

  async function handleAddMedicine(event) {
    event.preventDefault();
    setErrorMsg("");
    setStatusMsg("");

    const cleanName = medicineName.trim();
    const cleanTimes = Array.from(new Set(intakeTimes.map(normalizeIntakeTime).filter(Boolean))).sort();
    if (!cleanName) {
      setErrorMsg("Enter the prescribed medicine name.");
      return;
    }
    if (cleanTimes.length === 0) {
      setErrorMsg("Select at least one valid daily intake time.");
      return;
    }

    setSaving(true);
    const newEntry = {
      id: `med-${Date.now().toString(36)}`,
      medicineName: cleanName,
      dosage: dosage.trim() || "1 tablet",
      intakeTimes: cleanTimes,
      mealTiming,
      pushEnabled,
      active: true,
      createdAt: new Date().toISOString(),
    };

    const nextList = mergeMedicationReminders(reminders, newEntry);
    setReminders(nextList);
    persistLocal(nextList);
    onRemindersUpdated?.(nextList);

    if (isSignedIn && accessToken) {
      await syncWithProfile(nextList, { appendMedicationReminder: newEntry });
    }

    if (pushEnabled && typeof window !== "undefined" && "Notification" in window && Notification.permission === "default") {
      try {
        const perm = await Notification.requestPermission();
        setPermission(perm);
      } catch {
        // Ignore headless permission errors
      }
    }

    setMedicineName("");
    setDosage("");
    setIntakeTimes(["08:00"]);
    setStatusMsg(
      `Scheduled ${newEntry.medicineName} at ${newEntry.intakeTimes.map(formatIntakeTime12h).join(", ")}.`,
    );
    setSaving(false);
  }

  async function togglePushForMedicine(id) {
    const nextList = reminders.map((m) =>
      m.id === id ? { ...m, pushEnabled: !m.pushEnabled } : m,
    );
    setReminders(nextList);
    persistLocal(nextList);
    onRemindersUpdated?.(nextList);
    await syncWithProfile(nextList);
  }

  async function deleteMedicine(id) {
    const nextList = reminders.filter((m) => m.id !== id);
    setReminders(nextList);
    persistLocal(nextList);
    onRemindersUpdated?.(nextList);
    if (isSignedIn && accessToken) {
      await syncWithProfile(nextList, { deleteMedicationReminderId: id });
    }
  }

  function markTakenToday(med) {
    const todayKey = getLocalDateKey(new Date());
    const nextTaken = !takenTodayIds[med.id];
    const nextMap = { ...takenTodayIds, [med.id]: nextTaken };
    setTakenTodayIds(nextMap);
    try {
      const prevAll = JSON.parse(localStorage.getItem(MEDICATION_TAKEN_LOG_KEY) || "{}");
      localStorage.setItem(
        MEDICATION_TAKEN_LOG_KEY,
        JSON.stringify({ ...prevAll, [todayKey]: nextMap }),
      );
      const prevDoseMap = JSON.parse(localStorage.getItem(MEDICATION_DOSE_STATUS_KEY) || "{}");
      const nextDoseMap = { ...(prevDoseMap || {}) };
      for (const hhmm of med.intakeTimes || []) {
        nextDoseMap[makeDoseSlotKey(todayKey, med.id, hhmm)] = nextTaken ? "taken" : "pending";
      }
      localStorage.setItem(MEDICATION_DOSE_STATUS_KEY, JSON.stringify(nextDoseMap));
      window.dispatchEvent(new Event("swasth:medications-updated"));
    } catch {
      // Ignore quota errors
    }
  }

  function sendTestPush() {
    setErrorMsg("");
    const sample = reminders[0] || {
      id: "med-test-preview",
      medicineName: medicineName.trim() || "Metformin 500mg",
      dosage: dosage.trim() || "1 tablet after breakfast",
      intakeTimes: intakeTimes.map(normalizeIntakeTime).filter(Boolean),
    };
    triggerBrowserPushNotification(sample, formatIntakeTime12h(sample.intakeTimes?.[0] || "08:00"));
    setStatusMsg(`Test push alert sent for ${sample.medicineName}.`);
  }

  const nowDate = useMemo(() => new Date(nowTick), [nowTick]);

  return (
    <section
      aria-label="Medication reminder scheduler"
      className="rounded-xl border border-slate-200 bg-white p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-4">
        <div>
          <h2 className="flex items-center gap-2 text-base font-bold text-slate-950">
            <Pill className="h-4 w-4 text-teal-800" aria-hidden="true" />
            <span>Medication Reminder Scheduler</span>
          </h2>
          <p className="mt-0.5 text-xs text-slate-600">
            Add your prescribed medicines and set daily push notification times so doses are never missed.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-bold ${
              permission === "granted"
                ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                : "border-amber-200 bg-amber-50 text-amber-900"
            }`}
          >
            <Bell className="h-3 w-3" aria-hidden="true" />
            <span>
              {permission === "granted"
                ? "Push Alerts Enabled"
                : permission === "denied"
                  ? "In-App Alerts Active"
                  : permission === "unsupported"
                    ? "In-App Alerts Active"
                    : "Push Permission Pending"}
            </span>
          </span>

          {permission !== "granted" && permission !== "unsupported" && (
            <button
              type="button"
              onClick={requestPushPermission}
              className="min-h-[34px] rounded-lg border border-teal-800 bg-teal-50 px-3 py-1 text-xs font-bold text-teal-900 hover:bg-teal-100"
            >
              Enable Push Notifications
            </button>
          )}

          <button
            type="button"
            onClick={sendTestPush}
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1 text-xs font-semibold text-slate-800 hover:bg-slate-50"
          >
            <BellRing className="h-3.5 w-3.5 text-teal-800" aria-hidden="true" />
            <span>Send Test Alert</span>
          </button>
        </div>
      </div>

      <form onSubmit={handleAddMedicine} className="mt-4 space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-4">
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="block text-xs font-semibold text-slate-700">
            Prescribed Medicine
            <input
              type="text"
              required
              maxLength={120}
              placeholder="e.g. Metformin 500mg"
              value={medicineName}
              onChange={(e) => setMedicineName(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
            />
          </label>

          <label className="block text-xs font-semibold text-slate-700">
            Dosage
            <input
              type="text"
              maxLength={80}
              placeholder="e.g. 1 tablet"
              value={dosage}
              onChange={(e) => setDosage(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
            />
          </label>

          <label className="block text-xs font-semibold text-slate-700">
            Meal Timing
            <select
              value={mealTiming}
              onChange={(e) => setMealTiming(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
            >
              {MEAL_TIMING_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-xs font-semibold text-slate-700">Daily Intake Time(s)</p>
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              {intakeTimes.map((timeVal, idx) => (
                <div key={idx} className="flex items-center gap-1">
                  <input
                    type="time"
                    required
                    aria-label={`Daily intake time ${idx + 1}`}
                    value={timeVal}
                    onChange={(e) => updateTimeSlot(idx, e.target.value)}
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-medium text-slate-900"
                  />
                  {intakeTimes.length > 1 && (
                    <button
                      type="button"
                      aria-label={`Remove intake time ${idx + 1}`}
                      onClick={() => removeTimeSlot(idx)}
                      className="rounded p-1 text-slate-500 hover:bg-red-50 hover:text-red-700"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
              ))}
              {intakeTimes.length < 4 && (
                <button
                  type="button"
                  onClick={addTimeSlot}
                  className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Add Time</span>
                </button>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4">
            <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">
              <input
                type="checkbox"
                checked={pushEnabled}
                onChange={(e) => setPushEnabled(e.target.checked)}
              />
              <span>Daily push alert</span>
            </label>

            <button
              type="submit"
              disabled={saving}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-teal-800 px-4 py-2 text-xs font-bold text-white hover:bg-teal-900 disabled:opacity-60"
            >
              <AlarmClock className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{saving ? "Saving..." : "Schedule Medicine"}</span>
            </button>
          </div>
        </div>

        {errorMsg && (
          <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-900">
            {errorMsg}
          </p>
        )}

        {statusMsg && (
          <p role="status" className="flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-900">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{statusMsg}</span>
          </p>
        )}
      </form>

      <div className="mt-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
            Scheduled Daily Medications ({reminders.length})
          </h3>
          {!isSignedIn && (
            <Link href="/auth" className="text-xs font-semibold text-teal-800 hover:underline">
              Sign in to sync schedules across devices →
            </Link>
          )}
        </div>

        {reminders.length === 0 ? (
          <p className="mt-2.5 rounded-lg border border-dashed border-slate-300 bg-slate-50 p-4 text-xs text-slate-600">
            No prescribed medicines scheduled yet. Add a medicine and daily intake time above to receive push reminders.
          </p>
        ) : (
          <ul className="mt-2.5 divide-y divide-slate-200 rounded-lg border border-slate-200">
            {reminders.map((med) => {
              const mealLabel =
                MEAL_TIMING_OPTIONS.find((m) => m.id === med.mealTiming)?.label || "After Meal";
              const nextDose = getNextIntakeOccurrence(med, nowDate);
              const taken = Boolean(takenTodayIds[med.id]);

              return (
                <li key={med.id} className="flex flex-wrap items-center justify-between gap-3 p-3.5 text-xs">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`text-sm font-bold ${taken ? "line-through text-slate-500" : "text-slate-950"}`}>
                        {med.medicineName}
                      </span>
                      <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-semibold text-slate-700">
                        {med.dosage} · {mealLabel}
                      </span>
                      {nextDose && (
                        <span className="inline-flex items-center gap-1 rounded border border-teal-200 bg-teal-50 px-2 py-0.5 font-bold text-teal-900">
                          <Clock className="h-3 w-3" aria-hidden="true" />
                          <span>Next: {nextDose.label} ({nextDose.countdownLabel})</span>
                        </span>
                      )}
                    </div>

                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-slate-600">
                      <span>Daily times:</span>
                      {med.intakeTimes.map((t) => (
                        <span
                          key={t}
                          className="tabular-nums rounded bg-slate-100 px-2 py-0.5 font-semibold text-slate-800"
                        >
                          {formatIntakeTime12h(t)}
                        </span>
                      ))}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => markTakenToday(med)}
                      aria-pressed={taken}
                      className={`inline-flex min-h-[32px] items-center gap-1 rounded-lg border px-2.5 py-1 font-bold transition ${
                        taken
                          ? "border-emerald-700 bg-emerald-700 text-white"
                          : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                      }`}
                    >
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{taken ? "Taken Today" : "Mark Taken"}</span>
                    </button>

                    <button
                      type="button"
                      aria-pressed={med.pushEnabled}
                      onClick={() => togglePushForMedicine(med.id)}
                      className={`inline-flex min-h-[32px] items-center gap-1 rounded-lg border px-2.5 py-1 font-semibold ${
                        med.pushEnabled
                          ? "border-teal-700 bg-teal-50 text-teal-900"
                          : "border-slate-300 bg-slate-50 text-slate-600"
                      }`}
                    >
                      <Bell className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{med.pushEnabled ? "Push On" : "Push Off"}</span>
                    </button>

                    <button
                      type="button"
                      aria-label={`Remove ${med.medicineName}`}
                      onClick={() => deleteMedicine(med.id)}
                      className="rounded p-1.5 text-slate-500 hover:bg-red-50 hover:text-red-700"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
