"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { HeartPulse, PhoneCall, Pill, ShieldCheck } from "lucide-react";
import { decodeEmergencySummaryPayload } from "../../../lib/emergency-qr";

export default function ScannableEmergencySummaryPage() {
  const [summary, setSummary] = useState(null);
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const raw = new URLSearchParams(window.location.search).get("d") || "";
    const parsed = decodeEmergencySummaryPayload(raw);
    setSummary(parsed);
    setChecked(true);
  }, []);

  return (
    <div className="mx-auto max-w-xl px-4 py-10">
      <div className="rounded-lg border-2 border-red-700 bg-red-50 p-4 text-center">
        <p className="flex items-center justify-center gap-2 text-lg font-extrabold text-red-950">
          <HeartPulse className="h-5 w-5" aria-hidden="true" />
          <span>Emergency Medical &amp; ABHA Summary</span>
        </p>
        <p className="mt-1 text-xs font-semibold text-red-900">
          Verified patient-supplied emergency summary. For emergencies in India, call 108 or 112.
        </p>
      </div>

      {!checked && (
        <p role="status" className="mt-6 text-center text-sm text-slate-600">
          Decoding emergency health summary...
        </p>
      )}

      {checked && !summary && (
        <div role="alert" className="mt-6 rounded-xl border border-red-300 bg-red-50 p-5 text-sm text-red-950">
          <p className="font-bold">Emergency summary QR data is missing or invalid.</p>
          <p className="mt-1 text-xs">
            Generate a fresh scannable QR code from your Patient Health Hub or Emergency SOS Profile.
          </p>
          <Link href="/patient" className="mt-3 inline-block text-xs font-bold text-teal-900 underline">
            Open Patient Health Hub →
          </Link>
        </div>
      )}

      {summary && (
        <section
          aria-label="Scanned ABHA emergency medical card"
          className="mt-6 space-y-4 rounded-xl border-2 border-slate-900 bg-white p-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4">
            <div>
              <p className="text-xs font-bold uppercase text-slate-500">Patient</p>
              <h1 className="text-2xl font-extrabold text-slate-950">
                {summary.fullName || "Swasth Saathi Patient"}
              </h1>
            </div>
            <div className="rounded-lg border border-red-200 bg-red-100 px-4 py-2 text-center">
              <p className="text-[11px] font-bold uppercase text-red-900">Blood Group</p>
              <p className="text-xl font-extrabold text-red-950">{summary.bloodGroup || "Unknown"}</p>
            </div>
          </div>

          <div className="rounded-lg border border-teal-200 bg-teal-50 p-3.5 text-xs">
            <p className="flex items-center gap-1.5 font-bold uppercase tracking-wide text-teal-900">
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              <span>Linked ABHA Profile</span>
            </p>
            <dl className="mt-2 grid gap-2 sm:grid-cols-2">
              <div>
                <dt className="text-teal-800">ABHA Address</dt>
                <dd className="font-bold text-slate-950">{summary.abhaAddress || "Not specified"}</dd>
              </div>
              <div>
                <dt className="text-teal-800">ABHA Number</dt>
                <dd className="font-mono font-bold text-slate-950">{summary.abhaNumber || "Linked"}</dd>
              </div>
            </dl>
          </div>

          <div className="space-y-2.5 text-sm text-slate-800">
            <p>
              <strong className="text-slate-950">Critical Allergies:</strong>{" "}
              {summary.allergies || "None reported"}
            </p>
            <p>
              <strong className="text-slate-950">Key Conditions:</strong>{" "}
              {summary.conditions || "None reported"}
            </p>
            <p className="flex items-start gap-1.5">
              <Pill className="mt-0.5 h-4 w-4 shrink-0 text-teal-800" aria-hidden="true" />
              <span>
                <strong className="text-slate-950">Current Medications:</strong>{" "}
                {summary.medications || "None listed"}
              </span>
            </p>
          </div>

          {summary.emergencyContactPhone ? (
            <div className="rounded-lg border border-teal-700 bg-teal-50 p-4">
              <p className="text-xs font-bold uppercase text-teal-900">Emergency Contact</p>
              <p className="mt-1 text-base font-bold text-slate-950">
                {summary.emergencyContactName || "Primary Contact"} · {summary.emergencyContactPhone}
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <a
                  href={`tel:${summary.emergencyContactPhone}`}
                  className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg bg-teal-800 px-4 py-2 text-xs font-bold text-white"
                >
                  <PhoneCall className="h-4 w-4" aria-hidden="true" />
                  <span>Call Contact</span>
                </a>
                <a
                  href={`https://wa.me/${summary.emergencyContactPhone.replace(/\D/g, "")}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex min-h-[42px] items-center rounded-lg border border-teal-800 bg-white px-4 py-2 text-xs font-bold text-teal-900"
                >
                  Message on WhatsApp
                </a>
              </div>
            </div>
          ) : (
            <p className="rounded-lg bg-slate-50 p-3 text-xs text-slate-600">
              No emergency contact phone number specified on this card.
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4">
            <div className="flex flex-wrap gap-2">
              <a
                href="tel:108"
                className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg bg-red-700 px-4 py-2 text-xs font-bold text-white"
              >
                <PhoneCall className="h-4 w-4" aria-hidden="true" />
                <span>Call 108 Ambulance</span>
              </a>
              <a
                href="tel:112"
                className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg bg-red-900 px-4 py-2 text-xs font-bold text-white"
              >
                <PhoneCall className="h-4 w-4" aria-hidden="true" />
                <span>Call 112 Emergency</span>
              </a>
            </div>
            <Link href="/abdm" className="text-xs font-bold text-teal-800 underline">
              ABDM Exchange →
            </Link>
          </div>
        </section>
      )}
    </div>
  );
}
