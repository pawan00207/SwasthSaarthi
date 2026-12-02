"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  CheckCircle2,
  FileText,
  Mic,
  MicOff,
  Save,
  Trash2,
  Volume2,
} from "lucide-react";
import { useI18n } from "./I18nProvider";
import { useVoice } from "../lib/useVoice";
import {
  HEALTH_JOURNAL_CATEGORIES,
  HEALTH_JOURNAL_STORAGE_KEY,
  mergeHealthJournalEntries,
  sanitizeHealthJournalList,
} from "../lib/health-journal";

const QUICK_PROMPTS = [
  "Mild evening headache and slight dizziness since morning.",
  "Doctor advised continuing Metformin 500mg after breakfast and checking fasting glucose.",
  "Blood pressure felt normal today; walked 25 minutes.",
];

const EMPTY_LIST = [];

export default function VoiceHealthJournal({
  initialEntries = EMPTY_LIST,
  accessToken = "",
  isSignedIn = false,
  onJournalUpdated,
}) {
  const { language } = useI18n();
  const voice = useVoice(language);
  const [entries, setEntries] = useState([]);
  const [category, setCategory] = useState("symptoms");
  const [noteText, setNoteText] = useState("");
  const [usedVoice, setUsedVoice] = useState(false);
  const [saving, setSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");

  const initialEntriesKey = Array.isArray(initialEntries) ? JSON.stringify(initialEntries) : "";

  useEffect(() => {
    let localEntries = [];
    try {
      const saved = JSON.parse(localStorage.getItem(HEALTH_JOURNAL_STORAGE_KEY) || "[]");
      localEntries = sanitizeHealthJournalList(saved);
    } catch {
      localEntries = [];
    }
    const merged = sanitizeHealthJournalList([
      ...(Array.isArray(initialEntries) ? initialEntries : []),
      ...localEntries,
    ]);
    setEntries(merged);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialEntriesKey]);

  function persistLocal(list) {
    try {
      localStorage.setItem(HEALTH_JOURNAL_STORAGE_KEY, JSON.stringify(list));
    } catch {
      // Ignore quota errors
    }
  }

  function handleMicToggle() {
    setErrorMessage("");
    setStatusMessage("");
    if (voice.listening) {
      voice.stopListening();
      return;
    }
    voice.clearError();
    voice.listen(
      (transcript) => {
        const clean = String(transcript || "").trim();
        if (!clean) return;
        setNoteText((curr) => (curr.trim() ? `${curr.trim()} ${clean}` : clean));
        setUsedVoice(true);
        setStatusMessage("Voice transcript added. Review or tap Save to Profile.");
      },
      (errMsg) => {
        setErrorMessage(errMsg || "Could not capture microphone audio.");
      },
      { interim: true, continuous: false },
    );
  }

  async function handleSaveNote(event) {
    event.preventDefault();
    const clean = noteText.trim();
    if (!clean) {
      setErrorMessage("Speak into the microphone or type your symptoms/doctor notes first.");
      return;
    }

    setSaving(true);
    setErrorMessage("");
    setStatusMessage("");

    const newEntry = {
      id: `hj-${Date.now().toString(36)}`,
      category,
      note: clean,
      transcriptSource: usedVoice ? "voice" : "typed",
      recordedAt: new Date().toISOString(),
    };

    if (isSignedIn && accessToken) {
      try {
        const res = await fetch("/api/profile", {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({ appendJournalEntry: newEntry }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Failed to save note to profile.");
        const synced = sanitizeHealthJournalList(data.healthJournal || mergeHealthJournalEntries(entries, newEntry));
        setEntries(synced);
        persistLocal(synced);
        onJournalUpdated?.(synced);
        setNoteText("");
        setUsedVoice(false);
        setStatusMessage("Saved directly to your Supabase profile.");
        setSaving(false);
        return;
      } catch (err) {
        setErrorMessage(err.message || "Could not sync to cloud profile; saved locally on device.");
      }
    }

    const updated = mergeHealthJournalEntries(entries, newEntry);
    setEntries(updated);
    persistLocal(updated);
    onJournalUpdated?.(updated);
    setNoteText("");
    setUsedVoice(false);
    setStatusMessage(
      isSignedIn
        ? "Saved to your health journal."
        : "Saved locally on this device. Sign in to sync directly to your cloud profile.",
    );
    setSaving(false);
  }

  async function handleDeleteEntry(id) {
    const nextList = entries.filter((e) => e.id !== id);
    setEntries(nextList);
    persistLocal(nextList);
    onJournalUpdated?.(nextList);

    if (isSignedIn && accessToken) {
      await fetch("/api/profile", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ deleteJournalEntryId: id }),
      }).catch(() => {});
    }
  }

  return (
    <section
      aria-label="Voice Health Journal"
      className="rounded-xl border border-slate-200 bg-white p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-4">
        <div>
          <h2 className="flex items-center gap-2 text-base font-bold text-slate-950">
            <FileText className="h-4 w-4 text-teal-800" aria-hidden="true" />
            <span>Health Journal (Voice-to-Text Symptoms &amp; Doctor Notes)</span>
          </h2>
          <p className="mt-0.5 text-xs text-slate-600">
            Tap the microphone icon to dictate symptoms, prescriptions, or doctor instructions directly into your profile.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <span
            className={`rounded-md border px-2.5 py-1 text-[11px] font-bold ${
              isSignedIn
                ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                : "border-slate-200 bg-slate-50 text-slate-700"
            }`}
          >
            {isSignedIn ? "Profile Cloud Sync Active" : "Device Storage Preview"}
          </span>
        </div>
      </div>

      <form onSubmit={handleSaveNote} className="mt-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Journal entry category">
            {HEALTH_JOURNAL_CATEGORIES.map((item) => (
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={category === item.id}
                onClick={() => setCategory(item.id)}
                className={`rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                  category === item.id
                    ? "bg-slate-900 text-white"
                    : "border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={handleMicToggle}
            aria-pressed={voice.listening}
            aria-label={voice.listening ? "Stop voice recording" : "Record symptoms or doctor notes by voice"}
            className={`inline-flex min-h-[40px] items-center gap-2 rounded-full px-4 py-2 text-xs font-extrabold text-white shadow-sm transition ${
              voice.listening
                ? "animate-pulse bg-rose-700 hover:bg-rose-800"
                : "bg-teal-800 hover:bg-teal-900"
            }`}
          >
            {voice.listening ? (
              <MicOff className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Mic className="h-4 w-4" aria-hidden="true" />
            )}
            <span>{voice.listening ? "Stop Dictation" : "Tap Mic to Record"}</span>
          </button>
        </div>

        {(voice.listening || voice.interimTranscript) && (
          <p role="status" aria-live="polite" className="rounded-lg border border-teal-200 bg-teal-50 px-3 py-2 text-xs font-semibold text-teal-950">
            {voice.interimTranscript
              ? `Listening: "${voice.interimTranscript}"`
              : "Listening... speak your symptoms or doctor notes now."}
          </p>
        )}

        <div>
          <label htmlFor="health-journal-textarea" className="sr-only">
            Symptoms or doctor notes
          </label>
          <textarea
            id="health-journal-textarea"
            rows={3}
            maxLength={1000}
            placeholder="Tap the microphone icon above to speak your symptoms or doctor notes, or type them here..."
            value={noteText}
            onChange={(e) => setNoteText(e.target.value)}
            className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-teal-800 focus:outline-none"
          />
          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
            <div className="flex flex-wrap items-center gap-1.5">
              <span>Quick templates:</span>
              {QUICK_PROMPTS.map((tpl, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => {
                    setNoteText(tpl);
                    setUsedVoice(false);
                  }}
                  className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                >
                  + Sample {idx + 1}
                </button>
              ))}
            </div>
            <span className="tabular-nums">{noteText.length}/1000</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          {!isSignedIn ? (
            <Link href="/auth" className="text-xs font-semibold text-teal-800 hover:underline">
              Sign in to sync journal entries directly to your Supabase profile →
            </Link>
          ) : (
            <span className="text-xs text-slate-600">
              {voice.supported
                ? "Speech-to-Text microphone ready."
                : "SpeechRecognition unavailable in this browser; manual entry active."}
            </span>
          )}

          <button
            type="submit"
            disabled={saving || !noteText.trim()}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-teal-800 px-4 py-2 text-xs font-bold text-white hover:bg-teal-900 disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{saving ? "Saving..." : "Save to Profile"}</span>
          </button>
        </div>

        {(errorMessage || voice.error) && (
          <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-900">
            {errorMessage || voice.error}
          </p>
        )}

        {statusMessage && (
          <p role="status" className="flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-900">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{statusMessage}</span>
          </p>
        )}
      </form>

      <div className="mt-5 border-t border-slate-200 pt-4">
        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
          Saved Journal Entries ({entries.length})
        </h3>
        {entries.length === 0 ? (
          <p className="mt-2 rounded-lg border border-dashed border-slate-300 bg-slate-50 p-4 text-xs text-slate-600">
            No symptoms or doctor notes recorded yet. Tap the microphone icon above to record your first entry.
          </p>
        ) : (
          <ul className="mt-2.5 space-y-2.5">
            {entries.slice(0, 8).map((entry) => {
              const catLabel = HEALTH_JOURNAL_CATEGORIES.find((c) => c.id === entry.category)?.label || "Note";
              return (
                <li key={entry.id} className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="rounded bg-white px-2 py-0.5 font-bold text-teal-900 border border-teal-200">
                        {catLabel}
                      </span>
                      <span className="font-medium text-slate-600">
                        {entry.transcriptSource === "voice" ? "Voice Dictated" : "Written Note"}
                      </span>
                      <span className="tabular-nums text-slate-500">
                        {new Date(entry.recordedAt).toLocaleString()}
                      </span>
                    </div>
                    <div className="flex items-center gap-1">
                      {voice.ttsSupported && (
                        <button
                          type="button"
                          aria-label="Read journal note aloud"
                          onClick={() => voice.speak(entry.note)}
                          className="rounded p-1.5 text-slate-600 hover:bg-white hover:text-teal-900"
                        >
                          <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label="Delete journal entry"
                        onClick={() => handleDeleteEntry(entry.id)}
                        className="rounded p-1.5 text-slate-500 hover:bg-red-50 hover:text-red-700"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                  <p className="mt-1.5 text-sm text-slate-900">{entry.note}</p>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
