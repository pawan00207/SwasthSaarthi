"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { CalendarClock, X } from "lucide-react";
import { ensureSupabaseBrowser } from "../lib/supabase/browser";
import { extractUpcomingAppointments, formatReminderCountdown } from "../lib/appointment-reminders";

const DISMISS_STORAGE_KEY = "swasth_dismissed_appt_reminders";

export default function AppointmentReminderToast() {
  const [upcoming, setUpcoming] = useState([]);
  const [dismissedIds, setDismissedIds] = useState([]);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    try {
      const savedDismissed = JSON.parse(sessionStorage.getItem(DISMISS_STORAGE_KEY) || "[]");
      if (Array.isArray(savedDismissed)) setDismissedIds(savedDismissed);
    } catch {
      // Ignore sessionStorage errors
    }
  }, []);

  const refreshReminders = useCallback(async () => {
    let combined = [];
    try {
      const localList = JSON.parse(localStorage.getItem("healthx_appointments") || "[]");
      if (Array.isArray(localList)) combined = [...localList];
    } catch {
      // Ignore storage errors
    }

    try {
      const sb = await ensureSupabaseBrowser();
      const { data: sessionData } = (await sb?.auth.getSession()) || { data: { session: null } };
      if (sessionData?.session?.access_token) {
        const res = await fetch("/api/appointments", {
          headers: { Authorization: `Bearer ${sessionData.session.access_token}` },
          cache: "no-store",
        });
        if (res.ok) {
          const payload = await res.json();
          if (Array.isArray(payload?.appointments)) {
            combined = [...payload.appointments, ...combined];
          }
        }
      }
    } catch {
      // Keep local reminders if offline or unauthenticated
    }

    const nextUpcoming = extractUpcomingAppointments(combined, Date.now(), 72);
    setUpcoming(nextUpcoming);
    setNowMs(Date.now());
  }, []);

  useEffect(() => {
    refreshReminders();
    const timer = setInterval(refreshReminders, 60000);
    const handleEvent = () => refreshReminders();
    window.addEventListener("swasth:appointments-updated", handleEvent);
    window.addEventListener("storage", handleEvent);
    return () => {
      clearInterval(timer);
      window.removeEventListener("swasth:appointments-updated", handleEvent);
      window.removeEventListener("storage", handleEvent);
    };
  }, [refreshReminders]);

  const visible = upcoming.filter((item) => !dismissedIds.includes(item.id));
  if (visible.length === 0) return null;

  const primary = visible[0];

  function dismiss(id) {
    const next = [...new Set([...dismissedIds, id])];
    setDismissedIds(next);
    try {
      sessionStorage.setItem(DISMISS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage errors
    }
  }

  return (
    <aside
      role="region"
      aria-label="Upcoming appointment reminder"
      aria-live="polite"
      className="fixed bottom-20 right-4 z-40 w-[min(22rem,calc(100vw-2rem))] rounded-xl border border-teal-700 bg-white p-3.5 shadow-lg"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-2.5">
          <div className="mt-0.5 rounded-lg bg-teal-50 p-1.5 text-teal-800">
            <CalendarClock className="h-4 w-4" aria-hidden="true" />
          </div>
          <div className="min-w-0 text-xs">
            <p className="font-bold uppercase tracking-wide text-teal-900">
              Upcoming Appointment · {formatReminderCountdown(primary.startsMs, nowMs)}
            </p>
            <p className="mt-1 font-semibold text-slate-950">{primary.doctorName}</p>
            <p className="mt-0.5 text-slate-600 tabular-nums">
              {new Date(primary.startsMs).toLocaleString()} · {primary.hospital}
            </p>
            {visible.length > 1 && (
              <p className="mt-1 text-[11px] font-medium text-slate-500">
                +{visible.length - 1} more upcoming appointment{visible.length - 1 === 1 ? "" : "s"}
              </p>
            )}
            <div className="mt-2 flex items-center gap-3">
              <Link
                href="/appointments"
                className="font-bold text-teal-800 underline hover:text-teal-950"
              >
                View Appointments
              </Link>
              <button
                type="button"
                onClick={() => dismiss(primary.id)}
                className="font-semibold text-slate-600 hover:text-slate-900"
              >
                Dismiss
              </button>
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => dismiss(primary.id)}
          aria-label={`Dismiss reminder for ${primary.doctorName}`}
          className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </aside>
  );
}
