"use client";

import { useEffect, useState } from "react";
import {
  Award,
  CheckCircle2,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileBadge,
  KeyRound,
  Lock,
  ShieldCheck,
  Smartphone,
  X,
} from "lucide-react";

const LOGIN_METHODS = [
  { id: "mobile", label: "Mobile Number", placeholder: "10-digit mobile (e.g. 9876543210)", maxLength: 10 },
  { id: "aadhaar", label: "Aadhaar", placeholder: "12-digit Aadhaar number", maxLength: 12 },
  { id: "abha", label: "ABHA ID", placeholder: "e.g. aarav.sharma@abdm or 14-digit ABHA", maxLength: 64 },
];

export default function DigiLockerVerifySection({
  defaultAbhaIdentifier = "aarav.sharma@abdm",
  onVerified,
}) {
  const [status, setStatus] = useState(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [step, setStep] = useState(1); // 1 = Sign In, 2 = OTP, 3 = Consent
  const [method, setMethod] = useState("mobile");
  const [loginInput, setLoginInput] = useState("9876543210");
  const [securityPin, setSecurityPin] = useState("");
  const [showPin, setShowPin] = useState(false);
  const [otpChallenge, setOtpChallenge] = useState(null);
  const [otpCode, setOtpCode] = useState("");
  const [consentChallenge, setConsentChallenge] = useState(null);
  const [selectedDocs, setSelectedDocs] = useState(["ABHACARD", "ADHAR"]);
  const [citizenName, setCitizenName] = useState("");
  const [busy, setBusy] = useState(false);
  const [modalError, setModalError] = useState("");
  const [notice, setNotice] = useState("");
  const [verifiedData, setVerifiedData] = useState(null);

  useEffect(() => {
    fetch("/api/abdm/digilocker", { cache: "no-store" })
      .then((res) => res.json())
      .then((data) => setStatus(data))
      .catch(() => {});

    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      const dlParam = params.get("digilocker");
      if (dlParam === "verified") {
        fetch("/api/abdm/digilocker?consume=callback", { cache: "no-store" })
          .then((res) => res.json())
          .then((payload) => {
            if (payload?.result?.verified) {
              setVerifiedData(payload.result);
              onVerified?.(payload.result);
            }
          })
          .catch(() => {});
      } else if (dlParam === "denied") {
        setNotice("DigiLocker authorization was cancelled by the citizen.");
      } else if (dlParam === "error" || dlParam === "expired") {
        setNotice("DigiLocker OAuth session expired or failed validation. Please try again.");
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function openModal() {
    setModalError("");
    setNotice("");
    setStep(1);
    setOtpChallenge(null);
    setOtpCode("");
    setConsentChallenge(null);
    setSelectedDocs(["ABHACARD", "ADHAR"]);
    if (method === "abha" && !loginInput) {
      setLoginInput(defaultAbhaIdentifier || "");
    }
    setModalOpen(true);
  }

  function handleMethodSwitch(nextMethod) {
    setMethod(nextMethod);
    setModalError("");
    if (nextMethod === "mobile") setLoginInput("9876543210");
    else if (nextMethod === "aadhaar") setLoginInput("");
    else setLoginInput(defaultAbhaIdentifier || "aarav.sharma@abdm");
  }

  function handleLoginInputChange(val) {
    if (method === "mobile") {
      setLoginInput(val.replace(/[^\d]/g, "").slice(0, 10));
    } else if (method === "aadhaar") {
      setLoginInput(val.replace(/[^\d]/g, "").slice(0, 12));
    } else {
      setLoginInput(val.slice(0, 64));
    }
  }

  async function launchLiveOAuth() {
    setBusy(true);
    setModalError("");
    try {
      const res = await fetch("/api/abdm/digilocker", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "initiate_oauth",
          abhaIdentifier: defaultAbhaIdentifier,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not start DigiLocker OAuth.");
      if (data.authorizeUrl) {
        window.location.assign(data.authorizeUrl);
        return;
      }
      setNotice(data.message || "Live MeriPehchaan OAuth is not configured; using DigiLocker Sandbox Consent Mode.");
    } catch (err) {
      setModalError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function submitCredentials(event) {
    event.preventDefault();
    setBusy(true);
    setModalError("");
    try {
      const res = await fetch("/api/abdm/digilocker", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "send_otp",
          method,
          identifier: loginInput,
          securityPin,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "DigiLocker sign-in failed.");
      setOtpChallenge(data);
      setOtpCode("");
      setStep(2);
    } catch (err) {
      setModalError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function submitOtp(event) {
    event.preventDefault();
    if (!otpChallenge?.sessionToken) return;
    setBusy(true);
    setModalError("");
    try {
      const res = await fetch("/api/abdm/digilocker", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "verify_otp",
          sessionToken: otpChallenge.sessionToken,
          otp: otpCode,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Invalid DigiLocker OTP.");
      setConsentChallenge(data);
      setStep(3);
    } catch (err) {
      setModalError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function toggleDoc(doctype) {
    setSelectedDocs((curr) =>
      curr.includes(doctype) ? curr.filter((item) => item !== doctype) : [...curr, doctype],
    );
  }

  async function submitConsent(decision) {
    if (!consentChallenge?.consentToken) return;
    setBusy(true);
    setModalError("");
    try {
      const res = await fetch("/api/abdm/digilocker", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "authorize_consent",
          consentToken: consentChallenge.consentToken,
          decision,
          approvedDocs: selectedDocs,
          citizenName,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "DigiLocker consent authorization failed.");
      if (data.denied) {
        setModalOpen(false);
        setNotice(data.message || "Citizen declined DigiLocker consent.");
        return;
      }
      setVerifiedData(data);
      setModalOpen(false);
      setSecurityPin("");
      onVerified?.(data);
    } catch (err) {
      setModalError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function downloadIssuedJson() {
    if (!verifiedData?.issuedDocument) return;
    const blob = new Blob([JSON.stringify(verifiedData.issuedDocument, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${verifiedData.referenceId || "abha-digilocker"}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }

  const activeMethodMeta = LOGIN_METHODS.find((m) => m.id === method) || LOGIN_METHODS[0];

  return (
    <section
      className="rounded-xl border border-indigo-200 bg-gradient-to-br from-indigo-50/80 via-white to-teal-50/50 p-5"
      aria-label="DigiLocker ABHA Verification"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-2xl">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-md bg-[#1a4ba0] px-2.5 py-1 text-[11px] font-bold uppercase tracking-wider text-white">
              <Lock className="h-3 w-3" aria-hidden="true" />
              <span>MeriPehchaan · DigiLocker</span>
            </span>
            <span className="rounded-md border border-indigo-200 bg-white px-2.5 py-1 text-[11px] font-bold text-indigo-900">
              {status?.configured ? "OAuth 2.0 PKCE LIVE" : "DigiLocker Sandbox Consent Mode"}
            </span>
            {verifiedData?.verified && (
              <span className="inline-flex items-center gap-1 rounded-md border border-green-300 bg-green-100 px-2.5 py-1 text-[11px] font-bold text-green-900">
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>ABHA Verified via DigiLocker</span>
              </span>
            )}
          </div>
          <h2 className="mt-2.5 text-lg font-extrabold tracking-tight text-slate-950">
            Verify ABHA via DigiLocker (Official e-ABHA Pull)
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-slate-600">
            Authenticate with Mobile, Aadhaar, or ABHA ID + 6-digit Security PIN, approve OTP &amp; citizen consent, and pull your NHA-issued ABHA Card with cryptographic verification seal.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={openModal}
            className="inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-[#1a4ba0] px-5 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-[#143b80]"
          >
            <FileBadge className="h-4 w-4" aria-hidden="true" />
            <span>{verifiedData?.verified ? "Re-verify via DigiLocker" : "Verify ABHA via DigiLocker"}</span>
          </button>
        </div>
      </div>

      {notice && (
        <p role="status" className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs font-medium text-amber-950">
          {notice}
        </p>
      )}

      {verifiedData?.verified && (
        <div className="mt-4 rounded-xl border border-green-200 bg-white p-4 shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-3">
            <div>
              <p className="flex items-center gap-1.5 text-sm font-extrabold text-green-900">
                <Award className="h-4 w-4 text-green-700" aria-hidden="true" />
                <span>DigiLocker Issued ABHA Credential Verified</span>
              </p>
              <p className="mt-0.5 text-xs text-slate-600">
                Issuer: {verifiedData.issuer} · Mode: {verifiedData.modeLabel}
              </p>
            </div>
            <button
              type="button"
              onClick={downloadIssuedJson}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-bold text-slate-800 hover:bg-slate-100"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Download e-ABHA JSON</span>
            </button>
          </div>

          <dl className="mt-3 grid gap-3 text-xs sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <dt className="font-semibold uppercase text-slate-500">Holder / ABHA Address</dt>
              <dd className="mt-0.5 font-bold text-slate-950">
                {verifiedData.profile?.name} ({verifiedData.profile?.abhaAddress})
              </dd>
            </div>
            <div>
              <dt className="font-semibold uppercase text-slate-500">ABHA Number</dt>
              <dd className="mt-0.5 font-mono font-semibold text-teal-900">
                {verifiedData.profile?.abhaNumber}
              </dd>
            </div>
            <div>
              <dt className="font-semibold uppercase text-slate-500">DigiLocker Document URI</dt>
              <dd className="mt-0.5 break-all font-mono text-slate-900">
                {verifiedData.digilockerUri}
              </dd>
            </div>
            <div>
              <dt className="font-semibold uppercase text-slate-500">HMAC-SHA256 Seal</dt>
              <dd className="mt-0.5 font-mono text-slate-700">
                {verifiedData.signatureDigest?.slice(0, 18)}…
              </dd>
            </div>
          </dl>

          <p className="mt-3 text-[11px] text-slate-500">
            Ref: <span className="font-mono">{verifiedData.referenceId}</span> · Login: {verifiedData.maskedIdentifier} · Pulled {new Date(verifiedData.issuedAt).toLocaleString()}
          </p>
        </div>
      )}

      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="digilocker-modal-title"
        >
          <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
            {/* MeriPehchaan Header */}
            <div className="flex items-start justify-between gap-3 bg-[#1a4ba0] px-5 py-4 text-white">
              <div>
                <div className="flex items-center gap-2">
                  <ShieldCheck className="h-5 w-5 text-sky-200" aria-hidden="true" />
                  <h3 id="digilocker-modal-title" className="text-base font-extrabold tracking-tight">
                    MeriPehchaan · DigiLocker
                  </h3>
                </div>
                <p className="mt-0.5 text-xs text-sky-100">
                  {status?.configured
                    ? "OAuth 2.0 PKCE S256 Authorization Gateway"
                    : "DigiLocker Sandbox Consent Gateway · ABDM ABHA e-KYC"}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close DigiLocker verification modal"
                onClick={() => setModalOpen(false)}
                className="rounded-lg p-1.5 text-sky-100 hover:bg-white/15 hover:text-white"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            {/* Step Indicator */}
            <div className="grid grid-cols-3 border-b border-slate-200 bg-slate-50 px-5 py-2.5 text-[11px] font-bold">
              <span className={step >= 1 ? "text-[#1a4ba0]" : "text-slate-400"}>1. Sign In</span>
              <span className={`text-center ${step >= 2 ? "text-[#1a4ba0]" : "text-slate-400"}`}>2. OTP Verify</span>
              <span className={`text-right ${step >= 3 ? "text-[#1a4ba0]" : "text-slate-400"}`}>3. Citizen Consent</span>
            </div>

            <div className="p-5">
              {status?.configured && step === 1 && (
                <div className="mb-4 rounded-xl border border-indigo-200 bg-indigo-50 p-3.5">
                  <p className="text-xs font-bold text-indigo-950">
                    Live MeriPehchaan OAuth Credentials Detected
                  </p>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={launchLiveOAuth}
                    className="mt-2 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#1a4ba0] px-4 py-2 text-xs font-bold text-white hover:bg-[#143b80]"
                  >
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Continue on MeriPehchaan OAuth</span>
                  </button>
                </div>
              )}

              {step === 1 && (
                <form onSubmit={submitCredentials} className="space-y-4">
                  <div className="grid grid-cols-3 gap-2" role="tablist" aria-label="DigiLocker login method">
                    {LOGIN_METHODS.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        role="tab"
                        aria-selected={method === item.id}
                        onClick={() => handleMethodSwitch(item.id)}
                        className={`rounded-lg border px-3 py-2 text-xs font-bold transition ${
                          method === item.id
                            ? "border-[#1a4ba0] bg-indigo-50 text-[#1a4ba0]"
                            : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                        }`}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>

                  <div>
                    <label htmlFor="dl-identifier" className="block text-xs font-bold text-slate-800">
                      {activeMethodMeta.label}
                    </label>
                    <div className="relative mt-1">
                      <Smartphone className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-400" aria-hidden="true" />
                      <input
                        id="dl-identifier"
                        required
                        inputMode={method === "abha" ? "text" : "numeric"}
                        maxLength={activeMethodMeta.maxLength}
                        placeholder={activeMethodMeta.placeholder}
                        value={loginInput}
                        onChange={(e) => handleLoginInputChange(e.target.value)}
                        className="min-h-[42px] w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 font-mono text-sm focus:border-[#1a4ba0] focus:outline-none"
                      />
                    </div>
                  </div>

                  <div>
                    <label htmlFor="dl-pin" className="block text-xs font-bold text-slate-800">
                      6-Digit DigiLocker Security PIN
                    </label>
                    <div className="relative mt-1">
                      <KeyRound className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-400" aria-hidden="true" />
                      <input
                        id="dl-pin"
                        type={showPin ? "text" : "password"}
                        inputMode="numeric"
                        maxLength={6}
                        required
                        placeholder="Enter 6-digit Security PIN (e.g. 123456)"
                        value={securityPin}
                        onChange={(e) => setSecurityPin(e.target.value.replace(/[^\d]/g, "").slice(0, 6))}
                        className="min-h-[42px] w-full rounded-lg border border-slate-300 py-2 pl-9 pr-10 font-mono text-sm focus:border-[#1a4ba0] focus:outline-none"
                      />
                      <button
                        type="button"
                        aria-label={showPin ? "Hide Security PIN" : "Show Security PIN"}
                        onClick={() => setShowPin((v) => !v)}
                        className="absolute right-2.5 top-2.5 rounded p-1 text-slate-500 hover:bg-slate-100"
                      >
                        {showPin ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
                      </button>
                    </div>
                  </div>

                  {modalError && (
                    <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs font-medium text-red-900">
                      {modalError}
                    </p>
                  )}

                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setModalOpen(false)}
                      className="min-h-[40px] rounded-lg border border-slate-300 px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={busy || securityPin.length !== 6 || !loginInput.trim()}
                      className="min-h-[40px] rounded-lg bg-[#1a4ba0] px-5 py-2 text-xs font-bold text-white hover:bg-[#143b80] disabled:opacity-50"
                    >
                      {busy ? "Signing In..." : "Sign In & Send OTP"}
                    </button>
                  </div>
                </form>
              )}

              {step === 2 && otpChallenge && (
                <form onSubmit={submitOtp} className="space-y-4">
                  <div className="rounded-lg border border-indigo-200 bg-indigo-50 p-3.5 text-xs text-indigo-950">
                    <p className="font-semibold">{otpChallenge.message}</p>
                    {otpChallenge.sandboxOtp && (
                      <p className="mt-1.5 font-mono font-bold text-[#1a4ba0]">
                        DigiLocker Sandbox Verification OTP: {otpChallenge.sandboxOtp}
                      </p>
                    )}
                  </div>

                  <div>
                    <label htmlFor="dl-otp" className="block text-xs font-bold text-slate-800">
                      Enter 6-Digit DigiLocker OTP
                    </label>
                    <input
                      id="dl-otp"
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      required
                      placeholder="6-digit OTP"
                      value={otpCode}
                      onChange={(e) => setOtpCode(e.target.value.replace(/[^\d]/g, "").slice(0, 6))}
                      className="mt-1 min-h-[42px] w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-base tracking-widest focus:border-[#1a4ba0] focus:outline-none"
                    />
                  </div>

                  {modalError && (
                    <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs font-medium text-red-900">
                      {modalError}
                    </p>
                  )}

                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setModalError("");
                        setStep(1);
                      }}
                      className="min-h-[40px] rounded-lg border border-slate-300 px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
                    >
                      Back
                    </button>
                    <button
                      type="submit"
                      disabled={busy || otpCode.length !== 6}
                      className="min-h-[40px] rounded-lg bg-[#1a4ba0] px-5 py-2 text-xs font-bold text-white hover:bg-[#143b80] disabled:opacity-50"
                    >
                      {busy ? "Verifying OTP..." : "Verify OTP & Review Consent"}
                    </button>
                  </div>
                </form>
              )}

              {step === 3 && consentChallenge && (
                <div className="space-y-4">
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs">
                    <p className="font-bold text-slate-950">
                      Swasth Saathi Care Portal requests permission to pull your verified ABHA documents:
                    </p>
                    <p className="mt-1 text-slate-600">
                      ABHA Address: <span className="font-semibold text-teal-900">{consentChallenge.resolvedAbhaAddress}</span> · ABHA No:{" "}
                      <span className="font-mono font-semibold text-slate-900">{consentChallenge.resolvedAbhaNumber}</span>
                    </p>
                  </div>

                  <div>
                    <label htmlFor="dl-citizen-name" className="block text-xs font-bold text-slate-800">
                      Citizen Name on ABHA Card (Optional)
                    </label>
                    <input
                      id="dl-citizen-name"
                      type="text"
                      maxLength={80}
                      placeholder="Defaults to holder profile (e.g. Aarav Sharma)"
                      value={citizenName}
                      onChange={(e) => setCitizenName(e.target.value)}
                      className="mt-1 min-h-[38px] w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs focus:border-[#1a4ba0] focus:outline-none"
                    />
                  </div>

                  <div className="space-y-2">
                    <p className="text-xs font-bold text-slate-800">Issued Documents to Share</p>
                    {(consentChallenge.requestedDocuments || []).map((doc) => (
                      <label
                        key={doc.doctype}
                        className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-slate-200 bg-white p-3 text-xs hover:bg-slate-50"
                      >
                        <input
                          type="checkbox"
                          checked={selectedDocs.includes(doc.doctype)}
                          onChange={() => toggleDoc(doc.doctype)}
                          className="mt-0.5 h-4 w-4 accent-[#1a4ba0]"
                        />
                        <div>
                          <p className="font-bold text-slate-950">{doc.title}</p>
                          <p className="text-slate-600">
                            {doc.issuer} · Scopes: {doc.scopes.join(", ")}
                          </p>
                        </div>
                      </label>
                    ))}
                  </div>

                  {modalError && (
                    <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs font-medium text-red-900">
                      {modalError}
                    </p>
                  )}

                  <div className="flex items-center justify-between gap-2 pt-1">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => submitConsent("deny")}
                      className="min-h-[40px] rounded-lg border border-red-300 bg-white px-4 py-2 text-xs font-bold text-red-800 hover:bg-red-50"
                    >
                      Deny
                    </button>
                    <button
                      type="button"
                      disabled={busy || selectedDocs.length === 0}
                      onClick={() => submitConsent("allow")}
                      className="min-h-[40px] rounded-lg bg-[#1a4ba0] px-5 py-2 text-xs font-bold text-white hover:bg-[#143b80] disabled:opacity-50"
                    >
                      {busy ? "Pulling ABHA Card..." : "Allow & Pull Verified ABHA"}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
