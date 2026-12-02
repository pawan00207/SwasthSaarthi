"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, BedDouble, RefreshCw } from "lucide-react";
import LiveIndicator from "./LiveIndicator";
import { ensureSupabaseBrowser } from "../lib/supabase/browser";
import { useRealtimeRefresh } from "../lib/useRealtimeRefresh";
import hospitalsSeed from "../features/beds/data/hospitals.json";
import { buildDashboardBedSummary, classifyBedAvailabilityStatus } from "../lib/hospital-bed-service";

function getStatusBadge(hospital) {
  const status = hospital?.availabilityStatus || classifyBedAvailabilityStatus(hospital).status;
  if (status === "available") {
    return {
      label: hospital?.availabilityLabel || "Beds Available",
      cls: "bg-emerald-100 text-emerald-950 border-emerald-200",
    };
  }
  if (status === "limited") {
    return {
      label: hospital?.availabilityLabel || "Limited Capacity",
      cls: "bg-amber-100 text-amber-950 border-amber-200",
    };
  }
  return {
    label: hospital?.availabilityLabel || "At Full Capacity",
    cls: "bg-red-100 text-red-900 border-red-200",
  };
}

function getProviderLabel(feedMeta) {
  if (!feedMeta) return "Hospital Bed Integration Service";
  if (feedMeta.providerMode === "external-api") {
    return "External Hospital Bed API (HOSPITAL_BED_API_URL)";
  }
  if (feedMeta.source === "live-hms" || feedMeta.providerMode === "internal-live-hms") {
    return "Live Hospital Bed API Connected (/api/hospitals/live)";
  }
  return "Synced Hospital Network Feed";
}

export default function LiveHospitalBedsPanel() {
  const [hospitals, setHospitals] = useState(() => hospitalsSeed);
  const [summary, setSummary] = useState(() => buildDashboardBedSummary(hospitalsSeed));
  const [feedMeta, setFeedMeta] = useState(null);
  const [cityFilter, setCityFilter] = useState("");
  const [bedTypeFilter, setBedTypeFilter] = useState("all");
  const [refreshing, setRefreshing] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState(null);
  const [dbRealtimeConnected, setDbRealtimeConnected] = useState(false);

  const fetchLiveBeds = useCallback(async () => {
    setRefreshing(true);
    try {
      const res = await fetch("/api/hospitals/live", { cache: "no-store" });
      if (!res.ok) return;
      const payload = await res.json();
      if (Array.isArray(payload.hospitals) && payload.hospitals.length > 0) {
        setHospitals(payload.hospitals);
        setSummary(payload.summary || buildDashboardBedSummary(payload.hospitals));
      }
      setFeedMeta({
        source: payload.source,
        providerMode: payload.providerMode,
        integration: payload.integration || null,
      });
      setLastSyncedAt(payload.updatedAt || new Date().toISOString());
    } catch {
      // Keep last known live snapshot on transient fetch error
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    fetchLiveBeds();
  }, [fetchLiveBeds]);

  const streamConnected = useRealtimeRefresh(
    [{ name: "bed-inventory-live", private: false }],
    fetchLiveBeds,
    25000,
  );

  // Also subscribe directly to Supabase Realtime Postgres changes when configured
  useEffect(() => {
    let active = true;
    let client = null;
    let channel = null;
    ensureSupabaseBrowser().then((sb) => {
      if (!active || !sb) return;
      client = sb;
      channel = sb
        .channel("dashboard-bed-postgres-live")
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "bed_inventory" },
          () => {
            if (active) fetchLiveBeds();
          },
        )
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "hospitals" },
          () => {
            if (active) fetchLiveBeds();
          },
        )
        .subscribe((status) => {
          if (!active) return;
          setDbRealtimeConnected(status === "SUBSCRIBED");
        });
    });

    return () => {
      active = false;
      if (client && channel) {
        client.removeChannel(channel).catch(() => {});
      }
    };
  }, [fetchLiveBeds]);

  const cities = useMemo(() => {
    const uniq = new Set(hospitals.map((h) => h.city).filter(Boolean));
    return [...uniq].sort();
  }, [hospitals]);

  const visibleHospitals = useMemo(() => {
    return hospitals
      .filter((h) => {
        if (cityFilter && h.city !== cityFilter) return false;
        if (bedTypeFilter === "icu") return Number(h.icu || 0) > 0;
        if (bedTypeFilter === "oxygen") return Number(h.oxygen || 0) > 0;
        if (bedTypeFilter === "ventilator") return Number(h.ventilator || 0) > 0;
        if (bedTypeFilter === "pediatric") return Number(h.pediatric || 0) > 0;
        return true;
      })
      .slice(0, 6);
  }, [hospitals, cityFilter, bedTypeFilter]);

  return (
    <section
      aria-label="Live Hospital Bed Availability Status"
      className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <BedDouble className="h-5 w-5 text-teal-800" aria-hidden="true" />
            <h2 className="text-lg font-extrabold tracking-tight text-slate-950">
              Live Hospital Bed Availability Status
            </h2>
            <LiveIndicator connected={streamConnected || dbRealtimeConnected} />
          </div>
          <p className="mt-1 text-xs text-slate-600">
            {getProviderLabel(feedMeta)}
            {lastSyncedAt
              ? ` · Updated ${new Date(lastSyncedAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" })}`
              : ""}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={fetchLiveBeds}
            disabled={refreshing}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-800 hover:bg-slate-50 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} aria-hidden="true" />
            <span>{refreshing ? "Syncing..." : "Refresh Beds"}</span>
          </button>
          <Link
            href="/beds"
            className="inline-flex min-h-[38px] items-center gap-1 rounded-lg bg-teal-800 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-teal-900"
          >
            <span>Open Full Bed Tracker</span>
            <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        </div>
      </div>

      {/* Live Network Totals */}
      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-5">
        <div className="rounded-lg border border-teal-100 bg-teal-50/70 p-3">
          <p className="text-[11px] font-bold uppercase tracking-wide text-teal-900">ICU Available</p>
          <p className="mt-1 text-2xl font-extrabold text-slate-950 tabular-nums">{summary.icu}</p>
        </div>
        <div className="rounded-lg border border-sky-100 bg-sky-50/70 p-3">
          <p className="text-[11px] font-bold uppercase tracking-wide text-sky-900">Oxygen Beds</p>
          <p className="mt-1 text-2xl font-extrabold text-slate-950 tabular-nums">{summary.oxygen}</p>
        </div>
        <div className="rounded-lg border border-indigo-100 bg-indigo-50/70 p-3">
          <p className="text-[11px] font-bold uppercase tracking-wide text-indigo-900">Ventilators</p>
          <p className="mt-1 text-2xl font-extrabold text-slate-950 tabular-nums">{summary.ventilator}</p>
        </div>
        <div className="rounded-lg border border-amber-100 bg-amber-50/70 p-3">
          <p className="text-[11px] font-bold uppercase tracking-wide text-amber-900">Pediatric ICU</p>
          <p className="mt-1 text-2xl font-extrabold text-slate-950 tabular-nums">{summary.pediatric}</p>
        </div>
        <div className="col-span-2 rounded-lg border border-emerald-100 bg-emerald-50/70 p-3 sm:col-span-1">
          <p className="text-[11px] font-bold uppercase tracking-wide text-emerald-900">Ready Facilities</p>
          <p className="mt-1 text-2xl font-extrabold text-slate-950 tabular-nums">
            {summary.availableHospitals}/{summary.hospitalCount}
          </p>
        </div>
      </div>

      {/* Filters */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter dashboard hospitals by bed availability">
          {[
            ["all", "All Hospitals"],
            ["icu", "ICU Available"],
            ["oxygen", "Oxygen Ready"],
            ["ventilator", "Ventilator Ready"],
            ["pediatric", "Pediatric ICU"],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={bedTypeFilter === key}
              onClick={() => setBedTypeFilter(key)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                bedTypeFilter === key
                  ? "bg-slate-900 text-white"
                  : "border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">
          <span>City:</span>
          <select
            aria-label="Filter dashboard live beds by city"
            value={cityFilter}
            onChange={(e) => setCityFilter(e.target.value)}
            className="min-h-[34px] rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-900"
          >
            <option value="">All Cities</option>
            {cities.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </label>
      </div>

      {/* Live Hospital Status Cards */}
      {visibleHospitals.length === 0 ? (
        <p className="mt-4 rounded-lg border border-dashed border-slate-300 bg-slate-50 p-4 text-center text-xs text-slate-600">
          No hospitals match the selected city or bed filter.
        </p>
      ) : (
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {visibleHospitals.map((h) => {
            const badge = getStatusBadge(h);
            return (
              <article
                key={h.id}
                className="flex flex-col justify-between rounded-lg border border-slate-200 bg-slate-50/60 p-3.5"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-bold text-slate-950">{h.name}</h3>
                      <p className="text-xs text-slate-600">
                        {h.city}
                        {h.distance ? ` · ${h.distance} km` : ""}
                      </p>
                    </div>
                    <span className={`shrink-0 rounded border px-2 py-0.5 text-[11px] font-bold ${badge.cls}`}>
                      {badge.label}
                    </span>
                  </div>

                  <dl className="mt-3 grid grid-cols-4 gap-1.5 text-center text-xs">
                    <div className="rounded bg-white px-1.5 py-1.5 border border-slate-200">
                      <dt className="text-[10px] font-semibold text-slate-500">ICU</dt>
                      <dd className="font-extrabold text-slate-950 tabular-nums">{h.icu ?? 0}</dd>
                    </div>
                    <div className="rounded bg-white px-1.5 py-1.5 border border-slate-200">
                      <dt className="text-[10px] font-semibold text-slate-500">O₂</dt>
                      <dd className="font-extrabold text-slate-950 tabular-nums">{h.oxygen ?? 0}</dd>
                    </div>
                    <div className="rounded bg-white px-1.5 py-1.5 border border-slate-200">
                      <dt className="text-[10px] font-semibold text-slate-500">Vent</dt>
                      <dd className="font-extrabold text-slate-950 tabular-nums">{h.ventilator ?? 0}</dd>
                    </div>
                    <div className="rounded bg-white px-1.5 py-1.5 border border-slate-200">
                      <dt className="text-[10px] font-semibold text-slate-500">Ped</dt>
                      <dd className="font-extrabold text-slate-950 tabular-nums">{h.pediatric ?? 0}</dd>
                    </div>
                  </dl>
                </div>

                <div className="mt-2.5 flex items-center justify-between text-[11px] text-slate-500">
                  <span>{h.priceRange || "Hospital"}</span>
                  <Link href="/beds" className="font-bold text-teal-800 hover:underline">
                    Request Bed →
                  </Link>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
