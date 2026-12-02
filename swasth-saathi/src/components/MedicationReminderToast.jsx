"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Check, Pill, X } from "lucide-react";
import {
  MEDICATION_NOTIFICATION_LOG_KEY,
  MEDICATION_REMINDERS_STORAGE_KEY,
  MEDICATION_TAKEN_LOG_KEY,
  findDueMedicationReminders,
  getLocalDateKey,
  sanitizeMedicationReminderList,
} from "../lib/medication-reminders";

export default function MedicationReminderToast() {
  const [activeAlerts, setActiveAlerts] = useState([]);

  const checkDueMedications = useCallback(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(MEDICATION_REMINDERS_STORAGE_KEY) || "[]");
      const reminders = sanitizeMedicationReminderList(saved);
      if (reminders.length === 0) return;

      const notifLog = JSON.parse(localStorage.getItem(MEDICATION_NOTIFICATION_LOG_KEY) || "{}");
      const due = findDueMedicationReminders(reminders, new Date(), notifLog);
      if (due.length === 0) return;

      const nextLog = { ...(notifLog || {}) };
      for (const item of due) {
        nextLog[item.slotKey] = new Date().toISOString();
        if (typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted") {
          try {
            new Notification(`Medication Intake: ${item.reminder.medicineName}`, {
              body: `${item.reminder.dosage} scheduled for ${item.time12h}`,
              icon: "/favicon.png",
              tag: item.slotKey,
            });
          } catch {
            // Ignore browser Notification exceptions
          }
        }
      }
      localStorage.setItem(MEDICATION_NOTIFICATION_LOG_KEY, JSON.stringify(nextLog));
      setActiveAlerts((curr) => {
        const existingKeys = new Set(curr.map((a) => a.slotKey));
        return [...due.filter((d) => !existingKeys.has(d.slotKey)), ...curr].slice(0, 4);
      });
    } catch {
      // Ignore storage parsing issues
    }
  }, []);

  useEffect(() => {
    checkDueMedications();
    const timer = setInterval(checkDueMedications, 20_000);
    const handleUpdate = () => checkDueMedications();
    const handleTestPush = (event) => {
      const detail = event?.detail;
      if (!detail?.reminder) return;
      const slotKey = `test-${detail.reminder.id}-${Date.now()}`;
      setActiveAlerts((curr) => [
        {
          reminder: detail.reminder,
          time12h: detail.time12h || "Scheduled",
          slotKey,
        },
        ...curr,
      ].slice(0, 4));
    };

    window.addEventListener("swasth:medications-updated", handleUpdate);
    window.addEventListener("swasth:test-medication-push", handleTestPush);
    return () => {
      clearInterval(timer);
      window.removeEventListener("swasth:medications-updated", handleUpdate);
      window.removeEventListener("swasth:test-medication-push", handleTestPush);
    };
  }, [checkDueMedications]);

  if (activeAlerts.length === 0) return null;
  const current = activeAlerts[0];

  function dismissCurrent() {
    setActiveAlerts((curr) => curr.slice(1));
  }

  function markTakenAndDismiss() {
    try {
      const todayKey = getLocalDateKey(new Date());
      const prevAll = JSON.parse(localStorage.getItem(MEDICATION_TAKEN_LOG_KEY) || "{}");
      const todayMap = { ...(prevAll[todayKey] || {}), [current.reminder.id]: true };
      localStorage.setItem(
        MEDICATION_TAKEN_LOG_KEY,
        JSON.stringify({ ...prevAll, [todayKey]: todayMap }),
      );
    } catch {
      // Ignore storage errors
    }
    dismissCurrent();
  }

  return (
    <aside
      role="region"
      aria-label="Medication intake push alert"
      aria-live="assertive"
      className="fixed bottom-20 left-4 z-40 w-[min(22rem,calc(100vw-2rem))] rounded-xl border border-teal-800 bg-white p-3.5 shadow-lg"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-2.5">
          <div className="mt-0.5 rounded-lg bg-teal-50 p-1.5 text-teal-800">
            <Pill className="h-4 w-4" aria-hidden="true" />
          </div>
          <div className="min-w-0 text-xs">
            <p className="font-bold uppercase tracking-wide text-teal-900">
              Medication Reminder · {current.time12h}
            </p>
            <p className="mt-1 font-bold text-slate-950">{current.reminder.medicineName}</p>
            <p className="mt-0.5 text-slate-600">{current.reminder.dosage || "1 scheduled dose"}</p>
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={markTakenAndDismiss}
                className="inline-flex items-center gap-1 rounded bg-teal-800 px-2.5 py-1 font-bold text-white hover:bg-teal-900"
              >
                <Check className="h-3 w-3" aria-hidden="true" />
                <span>Mark Taken</span>
              </button>
              <Link href="/patient" className="font-bold text-teal-800 underline">
                Schedule
              </Link>
              <button
                type="button"
                onClick={dismissCurrent}
                className="font-semibold text-slate-600 hover:text-slate-900"
              >
                Dismiss
              </button>
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={dismissCurrent}
          aria-label={`Dismiss medication alert for ${current.reminder.medicineName}`}
          className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </aside>
  );
}
