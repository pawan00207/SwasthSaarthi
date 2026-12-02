"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ExternalLink, MapPin, Navigation, RefreshCw, Send, Webhook } from "lucide-react";
import SosMonitor from "../../../components/SOSMonitor";
import { ensureSupabaseBrowser } from "../../../lib/supabase/browser";

export default function SetupStatusPage() {
  const [integrations, setIntegrations] = useState([]);
  const [routingStatus, setRoutingStatus] = useState(null);
  const [telegramWebhook, setTelegramWebhook] = useState(null);
  const [webhookBusy, setWebhookBusy] = useState(false);
  const [webhookVerifyMsg, setWebhookVerifyMsg] = useState("");
  const [checkedAt, setCheckedAt] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [testPhone, setTestPhone] = useState("");
  const [testBusy, setTestBusy] = useState(false);
  const [testStatus, setTestStatus] = useState("");
  const [testError, setTestError] = useState("");

  const [tgType, setTgType] = useState("bed_request");
  const [tgBusy, setTgBusy] = useState(false);
  const [tgStatus, setTgStatus] = useState("");
  const [tgError, setTgError] = useState("");

  const [simEventId, setSimEventId] = useState("");
  const [simLabel, setSimLabel] = useState("Ambulance-04 (Test Responder)");
  const [simLat, setSimLat] = useState("28.6195");
  const [simLng, setSimLng] = useState("77.2190");
  const [simSendPin, setSimSendPin] = useState(false);
  const [simBusy, setSimBusy] = useState(false);
  const [simResult, setSimResult] = useState(null);
  const [simError, setSimError] = useState("");

  async function refresh() {
    setLoading(true);
    setError("");
    try {
      const [statusRes, monitorRes] = await Promise.all([
        fetch("/api/setup-status", { cache: "no-store" }),
        fetch("/api/sos/monitor", { cache: "no-store" }).catch(() => null),
      ]);
      const result = await statusRes.json();
      if (!statusRes.ok) throw new Error(result.error || "Could not check integration status.");
      setIntegrations(result.integrations || []);
      setRoutingStatus(result.routingStatus || null);
      setTelegramWebhook(result.telegramWebhook || null);
      setCheckedAt(result.checkedAt || "");
      if (monitorRes?.ok) {
        const mon = await monitorRes.json().catch(() => null);
        if (mon?.activeEvent?.eventId) {
          setSimEventId((prev) => prev.trim() || mon.activeEvent.eventId);
        }
      }
    } catch (reason) {
      setError(reason.message || "Could not check integration status.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    refresh();
  }, []);

  async function registerTelegramWebhook() {
    setWebhookBusy(true);
    setWebhookVerifyMsg("");
    try {
      const res = await fetch("/api/telegram/webhook-health", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "register" }),
        cache: "no-store",
      });
      const data = await res.json();
      setTelegramWebhook(data);
      setWebhookVerifyMsg(
        data.registered
          ? `Telegram webhook registered to ${data.urlHost} (${(data.allowedUpdates || []).join(", ")}).`
          : data.error || data.description || "Could not register Telegram webhook — getUpdates live poller remains active.",
      );
    } catch {
      setWebhookVerifyMsg("Could not reach /api/telegram/webhook-health.");
    } finally {
      setWebhookBusy(false);
    }
  }

  async function verifyWebhookHealth() {
    setWebhookBusy(true);
    setWebhookVerifyMsg("");
    try {
      const res = await fetch("/api/telegram/webhook-health", {
        method: "POST",
        cache: "no-store",
      });
      const data = await res.json();
      setTelegramWebhook(data);
      setWebhookVerifyMsg(
        data.ok
          ? data.urlSet
            ? `getWebhookInfo succeeded at ${new Date(data.checkedAt).toLocaleTimeString()} — webhook URL active.`
            : `getWebhookInfo succeeded at ${new Date(data.checkedAt).toLocaleTimeString()} — bot connected, real-time getUpdates bridge active.`
          : data.configured
            ? "Telegram getWebhookInfo returned an error or unreachable response."
            : "Telegram Bot token not configured on server (set TELEGRAM_BOT_TOKEN in .env.local).",
      );
    } catch {
      setWebhookVerifyMsg("Could not reach /api/telegram/webhook-health.");
    } finally {
      setWebhookBusy(false);
    }
  }

  async function simulateResponderUpdate(event) {
    event.preventDefault();
    setSimBusy(true);
    setSimError("");
    setSimResult(null);
    try {
      const supabase = await ensureSupabaseBrowser();
      const { data } = (await supabase?.auth.getSession()) || { data: { session: null } };
      const headers = { "Content-Type": "application/json" };
      if (data.session?.access_token) {
        headers.Authorization = `Bearer ${data.session.access_token}`;
      }
      const res = await fetch("/api/admin/simulate-responder", {
        method: "POST",
        headers,
        body: JSON.stringify({
          eventId: simEventId.trim() || undefined,
          responderLabel: simLabel.trim() || "Ambulance-04 (Test Responder)",
          latitude: Number(simLat),
          longitude: Number(simLng),
          sendTelegramPin: simSendPin,
        }),
      });
      const result = await res.json();
      if (!res.ok) throw new Error(result.error || "Could not simulate responder location.");
      setSimResult(result);
      if (result.eventId && !simEventId.trim()) {
        setSimEventId(result.eventId);
      }
    } catch (err) {
      setSimError(err.message || "Could not simulate responder location.");
    } finally {
      setSimBusy(false);
    }
  }

  async function sendTestWhatsapp(event) {
    event.preventDefault();
    setTestBusy(true);
    setTestStatus("");
    setTestError("");
    try {
      const supabase = await ensureSupabaseBrowser();
      const { data } = (await supabase?.auth.getSession()) || { data: { session: null } };
      if (!data.session?.access_token) {
        throw new Error("Sign in as an authorized administrator on /auth to send WhatsApp test dispatches.");
      }
      const response = await fetch("/api/whatsapp/test", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${data.session.access_token}`,
        },
        body: JSON.stringify({ to: testPhone }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not send test WhatsApp message.");
      setTestStatus(`Test message sent via ${result.provider} to ${result.recipientMask} (status: ${result.status}).`);
    } catch (err) {
      setTestError(err.message);
    } finally {
      setTestBusy(false);
    }
  }

  async function sendTestTelegram(event) {
    event.preventDefault();
    setTgBusy(true);
    setTgStatus("");
    setTgError("");
    try {
      const supabase = await ensureSupabaseBrowser();
      const { data } = (await supabase?.auth.getSession()) || { data: { session: null } };
      if (!data.session?.access_token) {
        throw new Error("Sign in as an authorized administrator on /auth to run Telegram bot API dispatches.");
      }
      const response = await fetch("/api/telegram/test", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${data.session.access_token}`,
        },
        body: JSON.stringify({ type: tgType }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not send test Telegram notification.");
      setTgStatus(`Telegram ${result.type} test sent to ${result.recipientMask} (status: ${result.status}).`);
    } catch (err) {
      setTgError(err.message);
    } finally {
      setTgBusy(false);
    }
  }

  const hasAllRequiredUpdates = Boolean(
    telegramWebhook?.allowedUpdates?.includes("message") &&
    telegramWebhook?.allowedUpdates?.includes("edited_message") &&
    telegramWebhook?.allowedUpdates?.includes("callback_query"),
  );

  return (
    <div className="mx-auto max-w-5xl px-4 py-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold text-teal-900">Integration setup status</h1>
          <p className="mt-2 text-slate-600">
            Only configuration and connectivity status are shown. Secret values are never sent to this page.
          </p>
        </div>
        <button
          onClick={refresh}
          disabled={loading}
          className="min-h-[44px] rounded border border-teal-800 px-4 py-2 font-semibold text-teal-900 disabled:opacity-60"
        >
          {loading ? "Checking..." : "Check again"}
        </button>
      </div>
      {error && <p role="alert" className="mt-4 rounded bg-red-50 p-3 text-red-900">{error}</p>}

      {/* Routing Provider & Telegram Webhook Diagnostics */}
      <div className="mt-6 grid gap-4 md:grid-cols-2">
        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-start justify-between gap-2">
            <h2 className="flex items-center gap-2 text-base font-bold text-slate-950">
              <Navigation className="h-4 w-4 text-teal-800" aria-hidden="true" />
              <span>Active Hospital Routing Provider</span>
            </h2>
            <span className={`text-xs font-bold uppercase ${routingStatus?.liveTrafficSupported ? "text-emerald-800" : "text-amber-800"}`}>
              {routingStatus?.liveTrafficSupported ? "Live Traffic Active" : "No Live Traffic Data"}
            </span>
          </div>
          {routingStatus ? (
            <div className="mt-3 space-y-2 text-sm text-slate-700">
              <p>
                Primary active provider: <strong className="text-slate-950">{routingStatus.activeLabel}</strong>
              </p>
              <p className="text-xs text-slate-600">
                Cascade order: Mapbox Driving-Traffic → TomTom Traffic → Mappls Traffic → Google Maps Routes API (Traffic) → OpenRouteService → OSRM Public fallback.
              </p>
              <ul className="mt-2 space-y-1 border-t border-slate-100 pt-2 text-xs">
                {(routingStatus.providers || []).map((p) => (
                  <li key={p.id} className="flex items-center justify-between">
                    <span>{p.label}</span>
                    <span className={p.configured ? "font-bold text-emerald-800" : "text-slate-500"}>
                      {p.configured ? (p.liveTraffic ? "Configured · Live traffic" : "Active · No live traffic") : "Key not set"}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="mt-2 text-xs text-slate-500">Checking routing provider chain...</p>
          )}
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-start justify-between gap-2">
            <h2 className="flex items-center gap-2 text-base font-bold text-slate-950">
              <Webhook className="h-4 w-4 text-teal-800" aria-hidden="true" />
              <span>Telegram Webhook Status (getWebhookInfo)</span>
            </h2>
            <span className={`text-xs font-bold uppercase ${telegramWebhook?.urlSet ? "text-emerald-800" : "text-amber-800"}`}>
              {telegramWebhook?.urlSet ? "Webhook Registered" : "Not Registered"}
            </span>
          </div>
          {telegramWebhook ? (
            <div className="mt-3 space-y-1.5 text-sm text-slate-700">
              <p>
                Endpoint host:{" "}
                <strong className="text-slate-950">
                  {telegramWebhook.urlHost || "Unset (register /api/telegram/webhook)"}
                </strong>
              </p>
              <p className="text-xs">
                Allowed updates:{" "}
                <strong className={hasAllRequiredUpdates ? "text-emerald-800" : "text-amber-900"}>
                  {telegramWebhook.allowedUpdates?.length
                    ? telegramWebhook.allowedUpdates.join(", ")
                    : "None explicitly set (must include message, edited_message, callback_query)"}
                </strong>
              </p>
              <p className="text-xs">
                Secret header verification:{" "}
                <strong>{telegramWebhook.secretTokenConfigured ? "Configured (TELEGRAM_WEBHOOK_SECRET)" : "Not set"}</strong>
                {" · "}
                Pending updates: <strong className="tabular-nums">{telegramWebhook.pendingUpdateCount ?? 0}</strong>
              </p>
              {telegramWebhook.lastErrorMessage && (
                <p className="rounded bg-amber-50 p-2 text-xs font-semibold text-amber-950">
                  Last Telegram webhook error: {telegramWebhook.lastErrorMessage}
                </p>
              )}
              <div className="flex flex-wrap gap-2 pt-2">
                <button
                  type="button"
                  onClick={verifyWebhookHealth}
                  disabled={webhookBusy}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded border border-teal-800 bg-white px-3 py-1.5 text-xs font-bold text-teal-900 hover:bg-teal-50 disabled:opacity-60"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${webhookBusy ? "animate-spin" : ""}`} aria-hidden="true" />
                  <span>{webhookBusy ? "Checking..." : "Verify Webhook Health (getWebhookInfo)"}</span>
                </button>
                <button
                  type="button"
                  onClick={registerTelegramWebhook}
                  disabled={webhookBusy}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded bg-teal-800 px-3 py-1.5 text-xs font-bold text-white hover:bg-teal-900 disabled:opacity-60"
                >
                  <Webhook className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Register Webhook</span>
                </button>
              </div>
              {webhookVerifyMsg && (
                <p role="status" className="mt-2 rounded bg-slate-50 p-2 text-xs font-semibold text-slate-800">
                  {webhookVerifyMsg}
                </p>
              )}
            </div>
          ) : (
            <p className="mt-2 text-xs text-slate-500">Checking Telegram webhook registration...</p>
          )}
        </section>
      </div>

      {/* Responder Flow Simulation & Live SOS Monitor */}
      <section className="mt-6 space-y-4 rounded-xl border border-teal-200 bg-white p-5">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-bold text-slate-950">
            <MapPin className="h-5 w-5 text-teal-800" aria-hidden="true" />
            <span>Simulate Responder Location Update (End-to-End Flow)</span>
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            Dispatches a simulated Telegram <code>edited_message.location</code> webhook update to test live responder coordinates, ETA recalculation, Realtime updates, and the SOS Monitor. If no SOS event is active, a safe Drill SOS event is created automatically.
          </p>
        </div>

        <form onSubmit={simulateResponderUpdate} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="text-xs font-semibold text-slate-800">
            Target SOS Event ID (optional)
            <input
              type="text"
              placeholder="Auto (latest open or Drill)"
              className="mt-1 min-h-[42px] w-full rounded border border-slate-400 px-3 py-2 text-sm"
              value={simEventId}
              onChange={(e) => setSimEventId(e.target.value)}
            />
          </label>
          <label className="text-xs font-semibold text-slate-800">
            Responder Label
            <input
              type="text"
              className="mt-1 min-h-[42px] w-full rounded border border-slate-400 px-3 py-2 text-sm"
              value={simLabel}
              onChange={(e) => setSimLabel(e.target.value)}
            />
          </label>
          <label className="text-xs font-semibold text-slate-800">
            Responder Latitude
            <input
              type="number"
              step="0.0001"
              required
              className="mt-1 min-h-[42px] w-full rounded border border-slate-400 px-3 py-2 text-sm tabular-nums"
              value={simLat}
              onChange={(e) => setSimLat(e.target.value)}
            />
          </label>
          <label className="text-xs font-semibold text-slate-800">
            Responder Longitude
            <input
              type="number"
              step="0.0001"
              required
              className="mt-1 min-h-[42px] w-full rounded border border-slate-400 px-3 py-2 text-sm tabular-nums"
              value={simLng}
              onChange={(e) => setSimLng(e.target.value)}
            />
          </label>
          <div className="flex flex-wrap items-center justify-between gap-3 sm:col-span-2 lg:col-span-4">
            <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-700">
              <input
                type="checkbox"
                className="h-4 w-4"
                checked={simSendPin}
                onChange={(e) => setSimSendPin(e.target.checked)}
              />
              <span>Also send live Telegram location pin via Bot API (if configured)</span>
            </label>
            <button
              type="submit"
              disabled={simBusy}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-teal-800 px-4 py-2 text-sm font-bold text-white hover:bg-teal-900 disabled:opacity-60"
            >
              <MapPin className="h-4 w-4" aria-hidden="true" />
              <span>{simBusy ? "Simulating Update..." : "Send Test Responder Location Update"}</span>
            </button>
          </div>
        </form>

        {simError && <p role="alert" className="rounded bg-red-50 p-3 text-sm font-semibold text-red-950">{simError}</p>}
        {simResult && (
          <div role="status" className="rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-xs text-emerald-950">
            <p className="font-bold">
              Responder location updated for SOS #{simResult.eventId} ({simResult.responderLocation?.responderLabel})
            </p>
            <p className="mt-1 tabular-nums">
              Coordinates: {simResult.responderLocation?.lat}, {simResult.responderLocation?.lng} · Timestamp:{" "}
              {new Date(simResult.simulatedAt).toLocaleTimeString()}
              {simResult.telegramPin ? ` · Telegram Pin: ${simResult.telegramPin.status}` : ""}
            </p>
            {simResult.trackingUrl && (
              <p className="mt-1.5">
                <Link
                  href={simResult.trackingUrl}
                  target="_blank"
                  className="inline-flex items-center gap-1 font-bold text-teal-900 underline"
                >
                  <span>Open Live Tracking Page ({simResult.trackingUrl})</span>
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
              </p>
            )}
          </div>
        )}

        <SosMonitor
          eventId={simResult?.eventId || simEventId.trim() || ""}
          trackingToken={simResult?.trackingToken || ""}
          compact
        />
      </section>

      {loading && integrations.length === 0 && <p role="status" className="mt-5">Testing integrations...</p>}
      <div className="mt-6 grid gap-3 sm:grid-cols-2">
        {integrations.map((integration) => (
          <article key={integration.name} className="rounded-lg border bg-white p-4">
            <div className="flex items-start justify-between gap-3">
              <h2 className="font-bold">{integration.name}</h2>
              <span
                className={`rounded px-2 py-1 text-xs font-bold ${
                  integration.ok
                    ? "bg-green-100 text-green-900"
                    : integration.state === "unavailable"
                      ? "bg-red-100 text-red-900"
                      : "bg-amber-100 text-amber-950"
                }`}
              >
                {integration.ok ? "LIVE · OK" : integration.configured ? "CONFIGURED · CHECK NETWORK" : "CACHED SNAPSHOT"}
              </span>
            </div>
            <p className="mt-2 text-sm text-slate-700">
              Environment keys: {integration.configured ? "present" : "missing"}
            </p>
            <p className="mt-1 text-sm text-slate-700">
              Live test: {integration.ok ? "succeeded" : integration.state === "unavailable" ? "failed or unavailable" : "not run"}
            </p>
          </article>
        ))}
      </div>

      {/* WhatsApp Test Trigger */}
      <section className="mt-8 rounded-xl border bg-white p-5">
        <h2 className="text-lg font-bold text-slate-950">Send test WhatsApp</h2>
        <p className="mt-1 text-sm text-slate-600">
          Verify your configured WhatsApp provider (Twilio Sandbox or Meta Cloud API) by sending a test alert.
        </p>
        <form onSubmit={sendTestWhatsapp} className="mt-4 flex flex-wrap items-end gap-3">
          <label className="text-sm font-semibold">
            Recipient WhatsApp number (with country code)
            <input
              required
              type="tel"
              placeholder="+919876543210"
              className="mt-1 block min-h-[44px] w-64 rounded border border-slate-400 px-3 py-2"
              value={testPhone}
              onChange={(e) => setTestPhone(e.target.value)}
            />
          </label>
          <button
            type="submit"
            disabled={testBusy}
            className="inline-flex min-h-[44px] items-center gap-2 rounded bg-teal-800 px-4 py-2 font-bold text-white disabled:opacity-60"
          >
            <Send className="h-4 w-4" aria-hidden="true" />
            <span>{testBusy ? "Sending..." : "Send test WhatsApp"}</span>
          </button>
        </form>
        {testStatus && <p role="status" className="mt-3 rounded bg-green-50 p-3 text-sm font-semibold text-green-950">{testStatus}</p>}
        {testError && <p role="alert" className="mt-3 rounded bg-red-50 p-3 text-sm font-semibold text-red-950">{testError}</p>}
      </section>

      {/* Telegram Admin Test Trigger */}
      <section className="mt-6 rounded-xl border bg-white p-5">
        <h2 className="text-lg font-bold text-slate-950">Send test Telegram alert &amp; location check (Authorized Admins)</h2>
        <p className="mt-1 text-sm text-slate-600">
          Verify Telegram Bot API notifications for Hospital Bed Requests, Emergency SOS alerts, and live location pin delivery. Requires administrator sign-in.
        </p>
        <form onSubmit={sendTestTelegram} className="mt-4 flex flex-wrap items-end gap-3">
          <label className="text-sm font-semibold">
            Notification type
            <select
              className="mt-1 block min-h-[44px] w-72 rounded border border-slate-400 bg-white px-3 py-2"
              value={tgType}
              onChange={(e) => setTgType(e.target.value)}
            >
              <option value="bed_request">Bed Request Notification</option>
              <option value="sos">SOS Emergency Alert (with Inline Buttons)</option>
              <option value="location">Send test location (Telegram pin check)</option>
              <option value="ping">Bot Connection Ping</option>
            </select>
          </label>
          <button
            type="submit"
            disabled={tgBusy}
            className="inline-flex min-h-[44px] items-center gap-2 rounded bg-teal-800 px-4 py-2 font-bold text-white disabled:opacity-60"
          >
            {tgType === "location" ? <MapPin className="h-4 w-4" aria-hidden="true" /> : <Send className="h-4 w-4" aria-hidden="true" />}
            <span>{tgBusy ? "Sending..." : tgType === "location" ? "Send test location" : "Send test Telegram"}</span>
          </button>
        </form>
        {tgStatus && <p role="status" className="mt-3 rounded bg-green-50 p-3 text-sm font-semibold text-green-950">{tgStatus}</p>}
        {tgError && <p role="alert" className="mt-3 rounded bg-red-50 p-3 text-sm font-semibold text-red-950">{tgError}</p>}
      </section>

      {checkedAt && (
        <p className="mt-4 text-sm text-slate-500">Last checked: {new Date(checkedAt).toLocaleString()}</p>
      )}
    </div>
  );
}
