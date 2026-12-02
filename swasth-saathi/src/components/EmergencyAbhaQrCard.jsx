"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import QRCode from "qrcode";
import {
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  HeartPulse,
  Printer,
  QrCode,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { generatePdf } from "../lib/generatePdf";
import {
  BLOOD_GROUP_OPTIONS,
  EMERGENCY_SUMMARY_STORAGE_KEY,
  LINKED_ABHA_STORAGE_KEY,
  buildEmergencyQrUrl,
  sanitizeEmergencyHealthSummary,
} from "../lib/emergency-qr";

const EMPTY_LIST = [];

export default function EmergencyAbhaQrCard({
  initialSummary = null,
  emergencyProfile = null,
  patientName = "",
  emergencyContact = "",
  medications = EMPTY_LIST,
  accessToken = "",
  isSignedIn = false,
}) {
  const [summary, setSummary] = useState(() =>
    sanitizeEmergencyHealthSummary({
      fullName: initialSummary?.fullName || emergencyProfile?.fullName || patientName || "",
      bloodGroup: initialSummary?.bloodGroup || emergencyProfile?.bloodGroup || "O+",
      abhaAddress: initialSummary?.abhaAddress || "",
      abhaNumber: initialSummary?.abhaNumber || "",
      allergies: initialSummary?.allergies || emergencyProfile?.allergies || "",
      conditions: initialSummary?.conditions || emergencyProfile?.conditions || "",
      medications: initialSummary?.medications || emergencyProfile?.medicines || "",
      emergencyContactName: initialSummary?.emergencyContactName || "",
      emergencyContactPhone: initialSummary?.emergencyContactPhone || emergencyContact || "",
    }),
  );
  const [qrDataUrl, setQrDataUrl] = useState("");
  const [qrUrl, setQrUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [abhaFetching, setAbhaFetching] = useState(false);
  const [copied, setCopied] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");
  const [errorMsg, setErrorMsg] = useState("");

  const activeMedNames = Array.isArray(medications) && medications.length > 0
    ? medications.map((m) => `${m.medicineName}${m.dosage ? ` (${m.dosage})` : ""}`).join(", ")
    : "";

  const initialSummaryKey = initialSummary ? JSON.stringify(initialSummary) : "";
  const emergencyProfileKey = emergencyProfile ? JSON.stringify(emergencyProfile) : "";

  useEffect(() => {
    let savedLocal = null;
    let linkedAbha = null;
    try {
      savedLocal = JSON.parse(localStorage.getItem(EMERGENCY_SUMMARY_STORAGE_KEY) || "null");
    } catch {
      savedLocal = null;
    }
    try {
      linkedAbha = JSON.parse(localStorage.getItem(LINKED_ABHA_STORAGE_KEY) || "null");
    } catch {
      linkedAbha = null;
    }

    setSummary((curr) =>
      sanitizeEmergencyHealthSummary({
        ...curr,
        ...(savedLocal || {}),
        ...(initialSummary || {}),
        fullName:
          initialSummary?.fullName ||
          savedLocal?.fullName ||
          emergencyProfile?.fullName ||
          linkedAbha?.name ||
          patientName ||
          curr.fullName,
        bloodGroup:
          initialSummary?.bloodGroup ||
          savedLocal?.bloodGroup ||
          emergencyProfile?.bloodGroup ||
          curr.bloodGroup ||
          "O+",
        abhaAddress:
          initialSummary?.abhaAddress ||
          savedLocal?.abhaAddress ||
          linkedAbha?.abhaAddress ||
          curr.abhaAddress ||
          "aarav.sharma@abdm",
        abhaNumber:
          initialSummary?.abhaNumber ||
          savedLocal?.abhaNumber ||
          linkedAbha?.abhaNumber ||
          curr.abhaNumber ||
          "91-4821-7734-9012",
        allergies:
          initialSummary?.allergies ||
          savedLocal?.allergies ||
          emergencyProfile?.allergies ||
          curr.allergies,
        conditions:
          initialSummary?.conditions ||
          savedLocal?.conditions ||
          emergencyProfile?.conditions ||
          curr.conditions,
        medications:
          initialSummary?.medications ||
          savedLocal?.medications ||
          emergencyProfile?.medicines ||
          activeMedNames ||
          curr.medications,
        emergencyContactPhone:
          initialSummary?.emergencyContactPhone ||
          savedLocal?.emergencyContactPhone ||
          emergencyContact ||
          curr.emergencyContactPhone,
      }),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialSummaryKey, emergencyProfileKey, patientName, emergencyContact, activeMedNames]);

  function updateField(field, value) {
    setSummary((curr) => ({ ...curr, [field]: value }));
  }

  async function syncFromAbdm() {
    const query = summary.abhaAddress.trim() || summary.abhaNumber.trim() || "aarav.sharma@abdm";
    setAbhaFetching(true);
    setErrorMsg("");
    setStatusMsg("");
    try {
      const res = await fetch("/api/abdm/abha", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identifier: query }),
      });
      const data = await res.json();
      if (!res.ok || !data?.profile) {
        throw new Error(data?.error || "Could not fetch ABHA profile.");
      }
      const next = {
        ...summary,
        fullName: summary.fullName || data.profile.name || "",
        abhaAddress: data.profile.abhaAddress || summary.abhaAddress,
        abhaNumber: data.profile.abhaNumber || summary.abhaNumber,
      };
      setSummary(next);
      try {
        localStorage.setItem(LINKED_ABHA_STORAGE_KEY, JSON.stringify(data.profile));
      } catch {
        // Ignore storage errors
      }
      setStatusMsg(`Linked ABHA profile ${data.profile.abhaAddress} synced from ABDM.`);
    } catch (err) {
      setErrorMsg(err.message || "ABHA profile lookup failed.");
    } finally {
      setAbhaFetching(false);
    }
  }

  async function handleGenerateQr(event) {
    event?.preventDefault?.();
    setErrorMsg("");
    setStatusMsg("");
    setCopied(false);

    const cleaned = sanitizeEmergencyHealthSummary({
      ...summary,
      updatedAt: new Date().toISOString(),
    });
    if (!cleaned.fullName) {
      setErrorMsg("Enter patient full name before generating an Emergency QR code.");
      return;
    }
    if (!cleaned.abhaAddress && !cleaned.abhaNumber) {
      setErrorMsg("Enter an ABHA Address or 14-digit ABHA Number to link this summary.");
      return;
    }

    setBusy(true);
    try {
      const origin = typeof window !== "undefined" ? window.location.origin : "";
      const nextUrl = buildEmergencyQrUrl(cleaned, origin);
      const dataUrl = await QRCode.toDataURL(nextUrl, {
        width: 320,
        margin: 2,
        color: { dark: "#0f172a", light: "#ffffff" },
      });

      setSummary(cleaned);
      setQrUrl(nextUrl);
      setQrDataUrl(dataUrl);

      try {
        localStorage.setItem(EMERGENCY_SUMMARY_STORAGE_KEY, JSON.stringify(cleaned));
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
          body: JSON.stringify({ emergencyAbhaSummary: cleaned }),
        }).catch(() => {});
      }

      setStatusMsg("Scannable Emergency ABHA QR Code generated and ready to download.");
    } catch (err) {
      setErrorMsg(err.message || "Could not generate Emergency QR Code.");
    } finally {
      setBusy(false);
    }
  }

  async function copyLink() {
    if (!qrUrl) return;
    try {
      await navigator.clipboard.writeText(qrUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setErrorMsg("Could not copy link automatically.");
    }
  }

  async function downloadEmergencyPdf() {
    if (!qrDataUrl) return;
    await generatePdf({
      fileName: "swasth-saathi-abha-emergency-card.pdf",
      title: "ABHA Emergency Health Summary Card",
      watermark: "EMERGENCY USE - CALL 108 / 112 IN INDIA",
      draw: (doc, fontFamily) => {
        doc.setFont(fontFamily);
        doc.setFontSize(13);
        doc.text(`Patient: ${summary.fullName || "Not set"}`, 16, 40);
        doc.text(`Blood Group: ${summary.bloodGroup || "Unknown"}`, 16, 50);
        doc.setFontSize(11);
        doc.text(`ABHA Address: ${summary.abhaAddress || "Not linked"}`, 16, 62);
        doc.text(`ABHA Number: ${summary.abhaNumber || "Not linked"}`, 16, 72);
        doc.text(`Allergies: ${summary.allergies || "None reported"}`, 16, 84, { maxWidth: 115 });
        doc.text(`Conditions: ${summary.conditions || "None reported"}`, 16, 98, { maxWidth: 115 });
        doc.text(`Medications: ${summary.medications || "None reported"}`, 16, 112, { maxWidth: 115 });
        doc.text(
          `Emergency Contact: ${summary.emergencyContactName || "Primary"} ${summary.emergencyContactPhone ? `(${summary.emergencyContactPhone})` : ""}`,
          16,
          128,
          { maxWidth: 175 },
        );
        doc.text("Emergency Helplines: 108 (Ambulance) / 112 (National Emergency)", 16, 140);
      },
      qrDataUrl,
    });
  }

  return (
    <section
      aria-label="ABHA Emergency Health Summary QR"
      className="rounded-xl border border-slate-200 bg-white p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-4">
        <div>
          <h2 className="flex items-center gap-2 text-base font-bold text-slate-950">
            <QrCode className="h-4 w-4 text-red-700" aria-hidden="true" />
            <span>Emergency Health Summary QR (Linked to ABHA)</span>
          </h2>
          <p className="mt-0.5 text-xs text-slate-600">
            Generate a downloadable, scannable QR code with your blood group, allergies, medications, and ABHA Health ID for first responders.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded-md border border-teal-200 bg-teal-50 px-2.5 py-1 text-[11px] font-bold text-teal-900">
            <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{summary.abhaAddress ? `Linked: ${summary.abhaAddress}` : "ABHA Ready"}</span>
          </span>
          <button
            type="button"
            disabled={abhaFetching}
            onClick={syncFromAbdm}
            className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${abhaFetching ? "animate-spin" : ""}`} aria-hidden="true" />
            <span>Sync ABHA</span>
          </button>
          <Link
            href="/abdm"
            className="inline-flex min-h-[34px] items-center rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-teal-800 hover:bg-slate-50"
          >
            Verify via DigiLocker →
          </Link>
        </div>
      </div>

      <div className="mt-4 grid gap-6 lg:grid-cols-[1.35fr_1fr]">
        <form onSubmit={handleGenerateQr} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-xs font-semibold text-slate-700">
              Patient Full Name
              <input
                type="text"
                required
                placeholder="e.g. Aarav Sharma"
                value={summary.fullName}
                onChange={(e) => updateField("fullName", e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              />
            </label>

            <label className="block text-xs font-semibold text-slate-700">
              Blood Group
              <select
                value={summary.bloodGroup}
                onChange={(e) => updateField("bloodGroup", e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-bold text-red-900"
              >
                {BLOOD_GROUP_OPTIONS.map((bg) => (
                  <option key={bg} value={bg}>
                    {bg}
                  </option>
                ))}
              </select>
            </label>

            <label className="block text-xs font-semibold text-slate-700">
              ABHA Address
              <input
                type="text"
                required
                placeholder="e.g. aarav.sharma@abdm"
                value={summary.abhaAddress}
                onChange={(e) => updateField("abhaAddress", e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-teal-900 font-semibold"
              />
            </label>

            <label className="block text-xs font-semibold text-slate-700">
              14-Digit ABHA Number
              <input
                type="text"
                placeholder="91-4821-7734-9012"
                value={summary.abhaNumber}
                onChange={(e) => updateField("abhaNumber", e.target.value)}
                className="font-mono mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              />
            </label>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-xs font-semibold text-slate-700">
              Critical Allergies
              <input
                type="text"
                placeholder="e.g. Penicillin, Sulfa drugs"
                value={summary.allergies}
                onChange={(e) => updateField("allergies", e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              />
            </label>

            <label className="block text-xs font-semibold text-slate-700">
              Key Medical Conditions
              <input
                type="text"
                placeholder="e.g. Type 2 Diabetes, Hypertension"
                value={summary.conditions}
                onChange={(e) => updateField("conditions", e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              />
            </label>
          </div>

          <label className="block text-xs font-semibold text-slate-700">
            Current Daily Medications
            <input
              type="text"
              placeholder="e.g. Metformin 500mg, Amlodipine 5mg"
              value={summary.medications}
              onChange={(e) => updateField("medications", e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
            />
          </label>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-xs font-semibold text-slate-700">
              Emergency Contact Name
              <input
                type="text"
                placeholder="e.g. Priya Sharma"
                value={summary.emergencyContactName}
                onChange={(e) => updateField("emergencyContactName", e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              />
            </label>

            <label className="block text-xs font-semibold text-slate-700">
              Emergency Contact Phone
              <input
                type="tel"
                placeholder="e.g. +91 9876543210"
                value={summary.emergencyContactPhone}
                onChange={(e) => updateField("emergencyContactPhone", e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              type="submit"
              disabled={busy}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-red-700 px-5 py-2 text-xs font-extrabold text-white shadow-sm hover:bg-red-800 disabled:opacity-60"
            >
              <QrCode className="h-4 w-4" aria-hidden="true" />
              <span>{busy ? "Generating QR..." : "Generate Emergency QR Code"}</span>
            </button>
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

        <div className="flex flex-col items-center justify-center rounded-xl border border-slate-200 bg-slate-50 p-5 text-center">
          {qrDataUrl ? (
            <>
              <div className="rounded-xl border-2 border-red-700 bg-white p-3 shadow-sm">
                <p className="mb-2 flex items-center justify-center gap-1 text-[11px] font-extrabold uppercase tracking-wider text-red-800">
                  <HeartPulse className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Emergency Medical QR · {summary.bloodGroup}</span>
                </p>
                <img
                  src={qrDataUrl}
                  alt={`Scannable emergency health summary QR code for ${summary.fullName} linked to ${summary.abhaAddress}`}
                  className="mx-auto h-48 w-48 rounded"
                />
                <p className="mt-2 text-xs font-bold text-slate-900">{summary.fullName}</p>
                <p className="font-mono text-[11px] text-teal-900">{summary.abhaAddress}</p>
              </div>

              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <a
                  href={qrDataUrl}
                  download={`swasth-saathi-emergency-qr-${(summary.abhaAddress || "abha").replace(/[^a-z0-9]/gi, "-")}.png`}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-teal-800 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-teal-900"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Download QR PNG</span>
                </a>

                <button
                  type="button"
                  onClick={downloadEmergencyPdf}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-800 hover:bg-slate-100"
                >
                  <Printer className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Card PDF</span>
                </button>

                <button
                  type="button"
                  onClick={copyLink}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                >
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{copied ? "Copied!" : "Copy Link"}</span>
                </button>

                <a
                  href={qrUrl}
                  className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-teal-700 bg-teal-50 px-3 py-1.5 text-xs font-bold text-teal-900 hover:bg-teal-100"
                >
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Preview Card</span>
                </a>
              </div>
            </>
          ) : (
            <div className="max-w-xs space-y-2 py-6">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full border border-red-200 bg-red-50 text-red-700">
                <QrCode className="h-7 w-7" aria-hidden="true" />
              </div>
              <p className="text-sm font-bold text-slate-900">Ready to Generate Emergency QR</p>
              <p className="text-xs leading-relaxed text-slate-600">
                Review your health summary &amp; linked ABHA details on the left, then click{" "}
                <strong>Generate Emergency QR Code</strong> to create a scannable, downloadable medical ID card.
              </p>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
