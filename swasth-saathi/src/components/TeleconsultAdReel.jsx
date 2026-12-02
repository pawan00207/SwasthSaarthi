"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CalendarCheck2, ChevronLeft, ChevronRight, Pause, Play, Radio, Video } from "lucide-react";
import LiveIndicator from "./LiveIndicator";
import { useRealtimeRefresh } from "../lib/useRealtimeRefresh";

const CHANNELS = [
  {
    id: "opd-cardiology",
    label: "OPD Video Consult",
    tag: "LIVE HOSPITAL OPD · 24x7 SPECIALISTS",
    title: "How Live Hospital Video Consultation Works",
    summary: "Pick an NMC-verified specialist, share blood pressure or lab reports, and join a private encrypted HD room in minutes.",
    src: "/videos/opd-cardiology-consult.mp4",
    specialty: "Cardiology",
    durationLabel: "Live Walk-Through",
  },
  {
    id: "rural-phc",
    label: "Rural PHC Tele-Triage",
    tag: "PRIMARY HEALTH DESK · ASSISTED CARE",
    title: "Assisted Village & Family Tele-Consultation",
    summary: "Local clinic nurses check vitals on-site and connect families directly with senior doctors across city hospitals.",
    src: "/videos/rural-phc-tele-triage.mp4",
    specialty: "General Medicine",
    durationLabel: "PHC Desk Broadcast",
  },
  {
    id: "accessible-sign",
    label: "Sign & Multilingual Care",
    tag: "INCLUSIVE CARE · SIGN LANGUAGE SUPPORT",
    title: "Sign-Language & Multilingual Doctor Consults",
    summary: "Accessible framing, sign-language fluent doctors, and live Hindi/English notes for every patient and family.",
    src: "/videos/accessible-sign-consult.mp4",
    specialty: "",
    signLanguageOnly: true,
    durationLabel: "Accessible Booth",
  },
  {
    id: "discharge-followup",
    label: "Ward & ICU Follow-Up",
    tag: "POST-DISCHARGE · LIVE VITALS SYNC",
    title: "Post-Discharge Recovery & Medication Review",
    summary: "Hospital teams review 30-day BP & glucose trends with discharged patients and keep medication schedules updated.",
    src: "/videos/discharge-bed-followup.mp4",
    specialty: "Cardiology",
    durationLabel: "Recovery Care",
  },
];

export default function TeleconsultAdReel({ doctorCount = 0, onSelectShowcase = null }) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [autoRotate, setAutoRotate] = useState(true);
  const [lastSyncedAt, setLastSyncedAt] = useState(null);
  const videoRef = useRef(null);

  const syncLiveBroadcast = useCallback(async () => {
    setLastSyncedAt(new Date().toISOString());
  }, []);

  useEffect(() => {
    setLastSyncedAt(new Date().toISOString());
  }, []);

  const liveConnected = useRealtimeRefresh(
    [{ name: "bed-inventory-live", private: false }],
    syncLiveBroadcast,
    30000,
  );

  const active = CHANNELS[activeIndex] || CHANNELS[0];

  useEffect(() => {
    const vid = videoRef.current;
    if (!vid) return;
    vid.muted = true;
    if (playing) {
      vid.play().catch(() => {});
    } else {
      vid.pause();
    }
  }, [activeIndex, playing]);

  useEffect(() => {
    if (!autoRotate || !playing) return undefined;
    const timer = setInterval(() => {
      setActiveIndex((curr) => (curr + 1) % CHANNELS.length);
    }, 9000);
    return () => clearInterval(timer);
  }, [autoRotate, playing]);

  function togglePlay() {
    const vid = videoRef.current;
    if (!vid) return;
    if (vid.paused) {
      vid.play().catch(() => {});
      setPlaying(true);
    } else {
      vid.pause();
      setPlaying(false);
    }
  }

  function selectChannel(index) {
    setAutoRotate(false);
    setActiveIndex(index);
    setPlaying(true);
  }

  return (
    <section
      aria-label="Hospital Teleconsultation Live Video Showcase"
      className="mt-5 overflow-hidden rounded-2xl border border-teal-800/20 bg-slate-950 text-white shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/90 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="inline-flex items-center gap-1.5 rounded bg-red-600 px-2.5 py-0.5 text-xs font-extrabold uppercase tracking-wide text-white">
            <Radio className="h-3.5 w-3.5 animate-pulse" aria-hidden="true" />
            <span>LIVE OPD REEL</span>
          </span>
          <h2 className="text-sm font-bold text-teal-100 sm:text-base">
            Hospital Teleconsultancy Live Walkthrough &amp; Services Showcase
          </h2>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <LiveIndicator connected={liveConnected} />
          {doctorCount > 0 && (
            <span className="rounded bg-teal-900/80 px-2.5 py-1 font-semibold text-teal-100 tabular-nums">
              {doctorCount} Verified Doctors Ready
            </span>
          )}
        </div>
      </div>

      <div className="grid lg:grid-cols-[1.45fr_1fr]">
        <div className="relative bg-black">
          <video
            ref={videoRef}
            key={active.src}
            src={active.src}
            autoPlay
            muted
            loop
            playsInline
            preload="auto"
            aria-label={active.title}
            className="aspect-video w-full bg-slate-900 object-cover"
          />

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 bg-slate-900/95 px-4 py-2.5 text-xs">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={togglePlay}
                aria-label={playing ? "Pause showcase video" : "Play showcase video"}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded border border-slate-600 bg-slate-800 px-3 py-1 font-semibold text-white hover:bg-slate-700"
              >
                {playing ? <Pause className="h-3.5 w-3.5" aria-hidden="true" /> : <Play className="h-3.5 w-3.5" aria-hidden="true" />}
                <span>{playing ? "Pause" : "Play"}</span>
              </button>
              <button
                type="button"
                onClick={() => selectChannel((activeIndex - 1 + CHANNELS.length) % CHANNELS.length)}
                aria-label="Previous teleconsultation video"
                className="inline-flex min-h-[34px] items-center rounded border border-slate-600 bg-slate-800 px-2 py-1 text-white hover:bg-slate-700"
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => selectChannel((activeIndex + 1) % CHANNELS.length)}
                aria-label="Next teleconsultation video"
                className="inline-flex min-h-[34px] items-center rounded border border-slate-600 bg-slate-800 px-2 py-1 text-white hover:bg-slate-700"
              >
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <label className="flex cursor-pointer items-center gap-2 text-slate-300">
              <input
                type="checkbox"
                checked={autoRotate}
                onChange={(e) => setAutoRotate(e.target.checked)}
                className="h-3.5 w-3.5 accent-teal-500"
              />
              <span>Auto-play ad reel ({activeIndex + 1}/{CHANNELS.length})</span>
            </label>
          </div>
        </div>

        <div className="flex flex-col justify-between bg-slate-900 p-4">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-teal-400">{active.tag}</p>
            <h3 className="mt-1 text-lg font-bold text-white">{active.title}</h3>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-300">{active.summary}</p>

            {typeof onSelectShowcase === "function" && (
              <button
                type="button"
                onClick={() =>
                  onSelectShowcase({
                    specialty: active.specialty || "",
                    signLanguageOnly: Boolean(active.signLanguageOnly),
                  })
                }
                className="mt-3 inline-flex min-h-[38px] items-center gap-2 rounded-lg bg-teal-600 px-4 py-2 text-xs font-bold text-white hover:bg-teal-500"
              >
                <CalendarCheck2 className="h-4 w-4" aria-hidden="true" />
                <span>
                  {active.signLanguageOnly
                    ? "Book Sign-Language Friendly Doctor"
                    : `Book ${active.specialty || "Verified"} Teleconsult`}
                </span>
              </button>
            )}
          </div>

          <div className="mt-4 space-y-1.5 border-t border-slate-800 pt-3">
            <p className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wide text-slate-400">
              <span>Live Hospital Broadcast Channels</span>
              <span className="font-normal text-slate-500">
                {lastSyncedAt
                  ? `Synced ${new Date(lastSyncedAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" })}`
                  : "Live Feed"}
              </span>
            </p>
            <div className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-1">
              {CHANNELS.map((ch, idx) => {
                const isSelected = idx === activeIndex;
                return (
                  <button
                    key={ch.id}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => selectChannel(idx)}
                    className={`flex items-center justify-between rounded-lg border px-3 py-2 text-left text-xs transition ${
                      isSelected
                        ? "border-teal-400 bg-teal-950/90 text-white"
                        : "border-slate-800 bg-slate-950/70 text-slate-300 hover:border-slate-700 hover:bg-slate-800/70"
                    }`}
                  >
                    <span className="flex items-center gap-2 font-semibold">
                      <Video className={`h-3.5 w-3.5 ${isSelected ? "text-teal-400" : "text-slate-500"}`} aria-hidden="true" />
                      <span>{ch.label}</span>
                    </span>
                    <span className="text-[11px] text-slate-400">{ch.durationLabel}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
