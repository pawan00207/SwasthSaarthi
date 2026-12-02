"use client";

import { useCallback, useEffect, useState } from "react";
import seed from "../../../features/beds/data/hospitals.json";
import { ensureSupabaseBrowser } from "../../../lib/supabase/browser";
import { useRealtimeRefresh } from "../../../lib/useRealtimeRefresh";
import LiveIndicator from "../../../components/LiveIndicator";

function isStale(timestamp) {
  return !timestamp || Date.now() - new Date(timestamp).getTime() > 6 * 60 * 60 * 1000;
}

export default function BedAdminPage() {
  const [hospitals, setHospitals] = useState(seed);
  const [selected, setSelected] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [requests, setRequests] = useState([]);
  const [corrections, setCorrections] = useState([]);
  const [audit, setAudit] = useState([]);
  const [lastUpdated, setLastUpdated] = useState("");
  const [accessToken, setAccessToken] = useState("");
  const [telegramStatus, setTelegramStatus] = useState({ configured: false, logs: [], loading: false, note: "" });

  const authorizedFetch = useCallback(
    async (url, options = {}) => {
      const response = await fetch(url, {
        ...options,
        headers: { ...options.headers, Authorization: `Bearer ${accessToken}` },
        cache: "no-store",
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Hospital admin request failed.");
      return result;
    },
    [accessToken],
  );

  const refresh = useCallback(async () => {
    if (!accessToken) return;
    const [hospitalData, requestData] = await Promise.all([
      fetch("/api/hospitals/live", { cache: "no-store" }).then(async (response) => {
        if (!response.ok) throw new Error("Could not refresh hospital inventory.");
        return response.json();
      }),
      authorizedFetch("/api/hospitals/requests"),
    ]);
    setHospitals(hospitalData.hospitals?.length ? hospitalData.hospitals : seed);
    setRequests(requestData.requests || []);
    const selectedHospital = hospitalData.hospitals?.find((hospital) => hospital.id === selected) || hospitalData.hospitals?.[0];
    if (!selected && selectedHospital) setSelected(selectedHospital.id);
    if (selectedHospital) {
      setLastUpdated(selectedHospital.staffUpdatedAt || selectedHospital.lastUpdated || "");
      const [details, corrData] = await Promise.all([
        authorizedFetch(`/api/hospitals/${encodeURIComponent(selectedHospital.id)}/beds`),
        authorizedFetch(`/api/hospitals/${encodeURIComponent(selectedHospital.id)}/accessibility-corrections`),
      ]);
      setAudit(details.audit || []);
      setCorrections(corrData.corrections || []);
    }
    try {
      const tgRes = await authorizedFetch("/api/admin/telegram-logs?type=bed_request_telegram");
      setTelegramStatus({ configured: Boolean(tgRes.configured), logs: tgRes.logs || [], loading: false, note: "" });
    } catch {
      // Keep previous telegram logs if forbidden/unreachable
    }
  }, [accessToken, authorizedFetch, selected]);

  const realtimeConnected = useRealtimeRefresh(
    selected ? ["bed-inventory-live", { name: `bed-requests-${selected}`, private: true }] : ["bed-inventory-live"],
    refresh,
    15000,
  );

  const refreshTelegramLogs = useCallback(async (tokenOverride = "") => {
    const activeToken = tokenOverride || accessToken;
    setTelegramStatus((curr) => ({ ...curr, loading: true }));
    try {
      if (activeToken) {
        const res = await fetch("/api/admin/telegram-logs?type=bed_request_telegram", {
          headers: { Authorization: `Bearer ${activeToken}` },
          cache: "no-store",
        });
        const data = await res.json();
        if (res.ok) {
          setTelegramStatus({ configured: Boolean(data.configured), logs: data.logs || [], loading: false, note: "" });
          return;
        }
      }
      const statusRes = await fetch("/api/public-config", { cache: "no-store" });
      const statusData = statusRes.ok ? await statusRes.json() : null;
      const tgConfigured = Boolean(statusData?.telegramConfigured);
      setTelegramStatus((curr) => ({
        ...curr,
        configured: tgConfigured,
        loading: false,
        note: "Sign in as Hospital Admin to inspect live Telegram dispatch logs.",
      }));
    } catch {
      setTelegramStatus((curr) => ({ ...curr, loading: false }));
    }
  }, [accessToken]);

  useEffect(() => {
    let active = true;
    async function initialize() {
      const supabase = await ensureSupabaseBrowser();
      if (!supabase) {
        setMessage("Sign in with an authorized hospital administrator account. Configure Supabase Auth and Prisma Postgres.");
        await refreshTelegramLogs("");
        return;
      }
      const { data, error } = await supabase.auth.getSession();
      if (error) throw error;
      if (!data.session) {
        setMessage("Sign in with an authorized hospital administrator account.");
        await refreshTelegramLogs("");
        return;
      }
      const token = data.session.access_token;
      setAccessToken(token);
      const response = await fetch("/api/profile", {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const profileResult = await response.json();
      if (!response.ok) throw new Error(profileResult.error || "Could not verify staff role.");
      if (profileResult.profile.role !== "hospital_admin" || !profileResult.profile.hospitalId) {
        setMessage("Hospital administrator access required. Ask an authorized administrator to assign your hospital role.");
        await refreshTelegramLogs(token);
        return;
      }
      const hospitalId = profileResult.profile.hospitalId;
      setSelected(hospitalId);
      const [hospitalResponse, requestResponse, inventoryResponse, corrResponse] = await Promise.all([
        fetch("/api/hospitals", { cache: "no-store" }),
        fetch("/api/hospitals/requests", { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" }),
        fetch(`/api/hospitals/${encodeURIComponent(hospitalId)}/beds`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" }),
        fetch(`/api/hospitals/${encodeURIComponent(hospitalId)}/accessibility-corrections`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        }),
      ]);
      const [hospitalData, requestData, inventoryData, corrData] = await Promise.all([
        hospitalResponse.json(),
        requestResponse.json(),
        inventoryResponse.json(),
        corrResponse.json(),
      ]);
      if (!hospitalResponse.ok || !requestResponse.ok || !inventoryResponse.ok) {
        throw new Error(hospitalData.error || requestData.error || inventoryData.error || "Could not load hospital staff data.");
      }
      if (!active) return;
      setHospitals(hospitalData.hospitals?.length ? hospitalData.hospitals : seed);
      setRequests(requestData.requests || []);
      setAudit(inventoryData.audit || []);
      setCorrections(corrData.corrections || []);
      const currentHosp = hospitalData.hospitals?.find((hospital) => hospital.id === hospitalId);
      setLastUpdated(currentHosp?.staffUpdatedAt || currentHosp?.lastUpdated || "");
      await refreshTelegramLogs(token);
    }
    initialize().catch((error) => {
      if (active) setMessage(error.message || "Could not load hospital admin data.");
    });
    return () => {
      active = false;
    };
  }, [refreshTelegramLogs]);

  const hospital = hospitals.find((item) => item.id === selected) || hospitals[0];

  function update(key, value) {
    setHospitals((items) =>
      items.map((item) =>
        item.id === selected
          ? { ...item, [key]: key === "staffWhatsapp" ? value : Math.max(0, Number(value)) }
          : item,
      ),
    );
  }

  function updateAccessibility(key, value) {
    setHospitals((items) =>
      items.map((item) =>
        item.id === selected
          ? { ...item, accessibility: { ...(item.accessibility || {}), [key]: value === "" ? null : value === "true" } }
          : item,
      ),
    );
  }

  async function save() {
    setBusy(true);
    setMessage("");
    try {
      const result = await authorizedFetch(`/api/hospitals/${encodeURIComponent(selected)}/beds`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(hospital),
      });
      setLastUpdated(result.staffUpdatedAt || result.lastUpdated);
      await refresh();
      setMessage("Hospital inventory saved. Connected users receive Realtime updates; polling remains the fallback.");
    } catch (error) {
      setMessage(error.message || "Could not update inventory.");
    } finally {
      setBusy(false);
    }
  }

  async function updateRequest(requestId, status) {
    try {
      await authorizedFetch("/api/hospitals/requests", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: requestId, status }),
      });
      await refresh();
      setMessage(`Request ${requestId} ${status}. Patient & live inventory updated.`);
    } catch (error) {
      setMessage(error.message || "Could not update request.");
    }
  }

  async function reviewCorrection(correctionId, status) {
    try {
      await authorizedFetch(`/api/hospitals/${encodeURIComponent(selected)}/accessibility-corrections`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ correctionId, status }),
      });
      await refresh();
      setMessage(`Accessibility correction ${status}.`);
    } catch (error) {
      setMessage(error.message || "Could not review accessibility correction.");
    }
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-8">
      <h1 className="text-3xl font-bold text-teal-900">Hospital Admin - Bed Inventory &amp; Accessibility</h1>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <LiveIndicator connected={realtimeConnected} />
        <p className="text-slate-700">Staff access is role-verified. Realtime updates are used when connected; polling is the fallback.</p>
      </div>
      {hospital && (
        <p className={`mt-4 rounded p-3 text-sm font-semibold ${isStale(lastUpdated) ? "bg-amber-100 text-amber-950" : "bg-green-50 text-green-900"}`}>
          Last staff update: {lastUpdated ? new Date(lastUpdated).toLocaleString() : "No inventory update recorded"}
          {isStale(lastUpdated) ? " · STALE (older than 6 hours)" : " · Live"}
        </p>
      )}
      {hospital && (
        <div className="mt-5 grid gap-4 sm:grid-cols-2 md:grid-cols-3">
          {[
            ["icu", "ICU"],
            ["oxygen", "Oxygen beds"],
            ["ventilator", "Ventilator"],
            ["pediatric", "Pediatric ICU"],
            ["general", "General beds"],
          ].map(([key, label]) => (
            <label key={key} className="text-sm font-semibold">
              {label}
              <input
                min="0"
                type="number"
                className="mt-1 min-h-[44px] w-full rounded border px-3 py-2"
                value={hospital[key] ?? 0}
                onChange={(event) => update(key, event.target.value)}
              />
            </label>
          ))}
          <label className="text-sm font-semibold">
            Staff WhatsApp alert phone
            <input
              type="tel"
              placeholder="+919876543210"
              className="mt-1 min-h-[44px] w-full rounded border px-3 py-2"
              value={hospital.staffWhatsapp ?? ""}
              onChange={(event) => update("staffWhatsapp", event.target.value)}
            />
          </label>
        </div>
      )}

      {hospital && (
        <fieldset className="mt-6 rounded-lg border bg-white p-4">
          <legend className="px-2 font-bold">Staff-verified accessibility information</legend>
          <p className="mb-3 text-sm text-slate-600">
            Set all fields to Yes or No to mark the information as staff-verified and timestamp it.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {[
              ["ramp", "Ramp"],
              ["elevator", "Elevator"],
              ["wheelchairEntrance", "Wheelchair entrance"],
              ["accessibleParking", "Accessible parking"],
            ].map(([key, label]) => {
              const value = hospital.accessibility?.[key];
              return (
                <label key={key} className="text-sm font-semibold">
                  {label}
                  <select
                    className="mt-1 min-h-[44px] w-full rounded border px-3 py-2"
                    value={value == null ? "" : String(value)}
                    onChange={(event) => updateAccessibility(key, event.target.value)}
                  >
                    <option value="">Unknown</option>
                    <option value="true">Yes</option>
                    <option value="false">No</option>
                  </select>
                </label>
              );
            })}
          </div>
        </fieldset>
      )}

      {hospital && (
        <button
          disabled={busy || !accessToken}
          onClick={save}
          className="mt-5 min-h-[44px] rounded bg-teal-800 px-5 py-2 font-bold text-white disabled:opacity-60"
        >
          {busy ? "Saving..." : "Update availability"}
        </button>
      )}
      {message && <p role="status" className="mt-4 rounded bg-amber-50 p-3 text-sm font-semibold">{message}</p>}

      {requests.length > 0 && (
        <section className="mt-8">
          <h2 className="text-xl font-bold">Bed requests</h2>
          <div className="mt-3 space-y-3">
            {requests.map((request) => (
              <article key={request.id} className="rounded-lg border bg-white p-4 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-bold">
                    #{request.id.slice(0, 8)} · {request.patientName}
                    {request.patientAge ? ` (${request.patientAge}y` : ""}
                    {request.patientGender ? `, ${request.patientGender})` : request.patientAge ? ")" : ""} · {request.bedType} ·{" "}
                    <span className="uppercase">{request.urgency}</span>
                  </p>
                  <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-bold uppercase">{request.status}</span>
                </div>
                <p className="mt-1 text-slate-700">
                  Contact: {request.whatsappPhone || request.patientPhone}
                  {request.attendantName ? ` · Attendant: ${request.attendantName} (${request.attendantPhone || "N/A"})` : ""}
                </p>
                {request.reason && <p className="mt-1 text-slate-700">Reason: {request.reason}</p>}
                {request.status === "pending" && (
                  <div className="mt-3 flex gap-2">
                    <button onClick={() => updateRequest(request.id, "accepted")} className="min-h-[40px] rounded bg-green-800 px-4 py-1.5 font-bold text-white">
                      Accept
                    </button>
                    <button onClick={() => updateRequest(request.id, "rejected")} className="min-h-[40px] rounded border border-red-700 px-4 py-1.5 font-bold text-red-900">
                      Reject
                    </button>
                  </div>
                )}
              </article>
            ))}
          </div>
        </section>
      )}

      {corrections.length > 0 && (
        <section className="mt-8">
          <h2 className="text-xl font-bold">Accessibility corrections queue</h2>
          <div className="mt-3 space-y-3">
            {corrections.map((corr) => (
              <article key={corr.id} className="rounded-lg border bg-white p-4 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-bold">
                    Correction #{corr.id.slice(0, 8)} · {new Date(corr.createdAt).toLocaleString()}
                  </p>
                  <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-bold uppercase">{corr.status}</span>
                </div>
                <p className="mt-1 text-slate-700">
                  Ramp: {corr.ramp || (corr.field === "ramp" ? String(corr.reportedValue) : "—")} ·
                  Elevator: {corr.elevator || (corr.field === "elevator" ? String(corr.reportedValue) : "—")} ·
                  Wheelchair entrance: {corr.wheelchairEntrance || (corr.field === "wheelchairEntrance" ? String(corr.reportedValue) : "—")} ·
                  Accessible parking: {corr.accessibleParking || (corr.field === "accessibleParking" ? String(corr.reportedValue) : "—")}
                </p>
                {corr.note && <p className="mt-1 text-slate-700">Note: {corr.note}</p>}
                {corr.photoUrl && (
                  <img src={corr.photoUrl} alt="Reported accessibility photo" className="mt-2 max-h-40 rounded border" />
                )}
                {corr.status === "pending" && (
                  <div className="mt-3 flex gap-2">
                    <button
                      onClick={() => reviewCorrection(corr.id, "approved")}
                      className="min-h-[40px] rounded bg-green-800 px-4 py-1.5 font-bold text-white"
                    >
                      Approve &amp; Staff-verify
                    </button>
                    <button
                      onClick={() => reviewCorrection(corr.id, "rejected")}
                      className="min-h-[40px] rounded border border-red-700 px-4 py-1.5 font-bold text-red-900"
                    >
                      Reject
                    </button>
                  </div>
                )}
              </article>
            ))}
          </div>
        </section>
      )}

      {audit.length > 0 && (
        <section className="mt-8">
          <h2 className="text-xl font-bold">Inventory audit log</h2>
          <ul className="mt-3 space-y-2">
            {audit.map((entry) => (
              <li key={entry.id} className="rounded border bg-white p-3 text-sm">
                <p>
                  <strong>{entry.actor.displayName || entry.actor.userId}</strong> · {new Date(entry.createdAt).toLocaleString()}
                </p>
                <p className="mt-1">
                  {(Array.isArray(entry.changes) ? entry.changes : [])
                    .map((change) => `${change.bedType}: ${change.before ?? "new"} → ${change.after}`)
                    .join(" · ") || "No count changes"}
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section aria-label="Telegram Bed Notification Logs" className="mt-8 rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
          <div>
            <h2 className="text-lg font-bold text-slate-950">Telegram Bed Availability Notification Logs</h2>
            <p className="mt-0.5 text-xs text-slate-600">
              {telegramStatus.configured
                ? "Telegram Bot Configured · Automatic dispatches when bed requests arrive (no patient PII)"
                : "Telegram Bot Not Configured · Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in .env.local"}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span
              className={`rounded px-2.5 py-1 text-xs font-bold uppercase ${
                telegramStatus.configured ? "bg-emerald-100 text-emerald-950" : "bg-amber-100 text-amber-950"
              }`}
            >
              {telegramStatus.configured ? "Telegram Active" : "Not Configured"}
            </span>
            <button
              type="button"
              onClick={() => refreshTelegramLogs()}
              disabled={telegramStatus.loading}
              className="min-h-[34px] rounded border border-slate-300 bg-slate-50 px-3 py-1 text-xs font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-60"
            >
              {telegramStatus.loading ? "Refreshing..." : "Refresh Logs"}
            </button>
          </div>
        </div>

        {telegramStatus.note && (
          <p className="mt-3 rounded border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
            {telegramStatus.note}
          </p>
        )}

        {telegramStatus.logs.length > 0 ? (
          <ul className="mt-3 divide-y divide-slate-100 text-xs">
            {telegramStatus.logs.map((entry) => (
              <li key={entry.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <div>
                  <p className="font-semibold text-slate-900">
                    {entry.summary || "Bed availability Telegram alert"}
                    {entry.externalId ? ` · Msg #${entry.externalId}` : ""}
                  </p>
                  <p className="text-slate-600">
                    Chat: {entry.recipientMask || "Configured chat"} · Type: {entry.messageType}
                  </p>
                </div>
                <div className="flex items-center gap-2 tabular-nums">
                  <span
                    className={`rounded px-2 py-0.5 font-bold uppercase ${
                      entry.status === "sent"
                        ? "bg-emerald-100 text-emerald-900"
                        : entry.status === "failed"
                          ? "bg-red-100 text-red-900"
                          : "bg-slate-100 text-slate-800"
                    }`}
                  >
                    {entry.status}
                  </span>
                  <span className="text-slate-500">{new Date(entry.createdAt).toLocaleString()}</span>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-3 text-xs text-slate-600">
            No recent Telegram bed request dispatches recorded in this session yet.
          </p>
        )}
      </section>
    </div>
  );
}
