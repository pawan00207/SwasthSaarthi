"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, BedDouble, RefreshCw, Search } from "lucide-react";
import { ensureSupabaseBrowser } from "../lib/supabase/browser";
import { useRealtimeRefresh } from "../lib/useRealtimeRefresh";
import { buildDashboardBedSummary, classifyBedAvailabilityStatus } from "../lib/hospital-bed-service";

function getAvailabilityTone(hospital) {
  const { status, label } = classifyBedAvailabilityStatus(hospital);
  const resolvedLabel = hospital?.availabilityLabel || label;
  if (status === "available") {
    return { label: resolvedLabel, textClass: "text-emerald-700" };
  }
  if (status === "limited") {
    return { label: resolvedLabel, textClass: "text-amber-700" };
  }
  return { label: resolvedLabel, textClass: "text-red-700" };
}

function describeFeedSource(feedMeta) {
  if (!feedMeta) return "Hospital Bed Availability Feed";
  if (feedMeta.providerMode === "external-api") {
    return "External Hospital Bed API";
  }
  if (feedMeta.source === "live-hms" || feedMeta.providerMode === "internal-live-hms") {
    return "Hospital Bed API Live";
  }
  return "Hospital Network Feed";
}

export default function HospitalStatusCard({ initialHospitals = null }) {
  const [hospitals, setHospitals] = useState(() => (Array.isArray(initialHospitals) ? initialHospitals : []));
  const [summary, setSummary] = useState(() =>
    Array.isArray(initialHospitals) ? buildDashboardBedSummary(initialHospitals) : buildDashboardBedSummary([]),
  );
  const [feedMeta, setFeedMeta] = useState(null);
  const [loading, setLoading] = useState(!Array.isArray(initialHospitals));
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [cityFilter, setCityFilter] = useState("");
  const [bedTypeFilter, setBedTypeFilter] = useState("all");
  const [lastSyncedAt, setLastSyncedAt] = useState(null);
  const [dbRealtimeConnected, setDbRealtimeConnected] = useState(false);

  const loadHospitalStatus = useCallback(async () => {
    setRefreshing(true);
    setError("");
    try {
      const response = await fetch("/api/hospitals/live", { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) {
        throw new Error(payload?.error || "Could not load live hospital bed status.");
      }
      const rows = Array.isArray(payload.hospitals) ? payload.hospitals : [];
      setHospitals(rows);
      setSummary(payload.summary || buildDashboardBedSummary(rows));
      setFeedMeta({
        source: payload.source,
        providerMode: payload.providerMode,
        integration: payload.integration || null,
      });
      setLastSyncedAt(payload.updatedAt || new Date().toISOString());
    } catch (err) {
      setError(err.message || "Unable to fetch live hospital bed availability.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadHospitalStatus();
  }, [loadHospitalStatus]);

  const streamConnected = useRealtimeRefresh(
    [{ name: "bed-inventory-live", private: false }],
    loadHospitalStatus,
    25000,
  );

  useEffect(() => {
    let active = true;
    let client = null;
    let channel = null;

    ensureSupabaseBrowser()
      .then((sb) => {
        if (!active || !sb) return;
        client = sb;
        channel = sb
          .channel("hospital-status-card-realtime")
          .on("postgres_changes", { event: "*", schema: "public", table: "BedInventory" }, () => {
            if (active) loadHospitalStatus();
          })
          .on("postgres_changes", { event: "*", schema: "public", table: "bed_inventory" }, () => {
            if (active) loadHospitalStatus();
          })
          .on("postgres_changes", { event: "*", schema: "public", table: "Hospital" }, () => {
            if (active) loadHospitalStatus();
          })
          .on("postgres_changes", { event: "*", schema: "public", table: "hospitals" }, () => {
            if (active) loadHospitalStatus();
          })
          .subscribe((status) => {
            if (!active) return;
            setDbRealtimeConnected(status === "SUBSCRIBED");
          });
      })
      .catch(() => {});

    return () => {
      active = false;
      if (client && channel) {
        client.removeChannel(channel).catch(() => {});
      }
    };
  }, [loadHospitalStatus]);

  const cities = useMemo(() => {
    return [...new Set(hospitals.map((h) => h.city).filter(Boolean))].sort();
  }, [hospitals]);

  const filteredHospitals = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return hospitals
      .filter((h) => {
        if (cityFilter && h.city !== cityFilter) return false;
        if (bedTypeFilter === "icu" && Number(h.icu || 0) <= 0) return false;
        if (bedTypeFilter === "oxygen" && Number(h.oxygen || 0) <= 0) return false;
        if (bedTypeFilter === "ventilator" && Number(h.ventilator || 0) <= 0) return false;
        if (bedTypeFilter === "pediatric" && Number(h.pediatric || 0) <= 0) return false;
        if (q) {
          const matchText = `${h.name || ""} ${h.city || ""} ${h.state || ""}`.toLowerCase();
          if (!matchText.includes(q)) return false;
        }
        return true;
      })
      .slice(0, 8);
  }, [hospitals, searchQuery, cityFilter, bedTypeFilter]);

  const isLiveConnected = Boolean(streamConnected || dbRealtimeConnected);
  const formattedSyncTime = lastSyncedAt
    ? new Date(lastSyncedAt).toLocaleTimeString("en-IN", {
        hour: "2-digit",
        minute: "2-digit",
        timeZone: "Asia/Kolkata",
      })
    : null;

  return (
    <section
      aria-labelledby="hospital-status-heading"
      data-testid="hospital-status-card"
      className="rounded-xl border border-slate-200 bg-white p-5"
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-start justify-between gap-4 pb-4">
        <div>
          <h2 id="hospital-status-heading" className="flex items-center gap-2 text-lg font-bold tracking-tight text-slate-950">
            <BedDouble className="h-5 w-5 text-teal-800" aria-hidden="true" />
            <span>Hospital Status</span>
          </h2>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-600">
            <span>{describeFeedSource(feedMeta)}</span>
            <span aria-hidden="true">·</span>
            <span className={isLiveConnected ? "font-semibold text-emerald-700" : "text-slate-600"}>
              {isLiveConnected ? "Real-time sync active" : "Synced snapshot"}
            </span>
            {formattedSyncTime && (
              <>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">Updated {formattedSyncTime} IST</span>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={loadHospitalStatus}
            disabled={refreshing}
            className="inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 transition-colors hover:bg-slate-50 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} aria-hidden="true" />
            <span>{refreshing ? "Refreshing..." : "Refresh"}</span>
          </button>
          <Link
            href="/beds"
            className="inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg bg-teal-800 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-teal-900"
          >
            <span>Open Bed Tracker</span>
            <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        </div>
      </div>

      {/* KPI Totals Strip (Hairline Dividers, Zero Nested Cards) */}
      <dl className="grid grid-cols-2 divide-y divide-slate-200 border-y border-slate-200 sm:grid-cols-5 sm:divide-x sm:divide-y-0">
        <div className="py-3 sm:pr-4">
          <dt className="text-xs font-medium text-slate-600">ICU Beds</dt>
          <dd className="mt-1 text-2xl font-bold text-slate-950 tabular-nums">{summary.icu}</dd>
        </div>
        <div className="py-3 sm:px-4">
          <dt className="text-xs font-medium text-slate-600">Oxygen Beds</dt>
          <dd className="mt-1 text-2xl font-bold text-slate-950 tabular-nums">{summary.oxygen}</dd>
        </div>
        <div className="py-3 sm:px-4">
          <dt className="text-xs font-medium text-slate-600">Ventilators</dt>
          <dd className="mt-1 text-2xl font-bold text-slate-950 tabular-nums">{summary.ventilator}</dd>
        </div>
        <div className="py-3 sm:px-4">
          <dt className="text-xs font-medium text-slate-600">Pediatric ICU</dt>
          <dd className="mt-1 text-2xl font-bold text-slate-950 tabular-nums">{summary.pediatric}</dd>
        </div>
        <div className="col-span-2 py-3 sm:col-span-1 sm:pl-4">
          <dt className="text-xs font-medium text-slate-600">Ready Facilities</dt>
          <dd className="mt-1 text-2xl font-bold text-slate-950 tabular-nums">
            {summary.availableHospitals}/{summary.hospitalCount}
          </dd>
        </div>
      </dl>

      {/* Filter & Search Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 py-4">
        <div
          className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1"
          role="group"
          aria-label="Filter hospitals by bed type"
        >
          {[
            ["all", "All"],
            ["icu", "ICU"],
            ["oxygen", "Oxygen"],
            ["ventilator", "Ventilator"],
            ["pediatric", "Pediatric"],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={bedTypeFilter === key}
              onClick={() => setBedTypeFilter(key)}
              className={`whitespace-nowrap shrink-0 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                bedTypeFilter === key
                  ? "bg-white text-slate-950 shadow-sm"
                  : "text-slate-600 hover:text-slate-950"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="relative flex items-center">
            <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
            <input
              type="search"
              aria-label="Search hospital by name or city"
              placeholder="Search hospital or city..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="min-h-[36px] w-48 rounded-lg border border-slate-300 bg-white pl-8 pr-3 text-xs text-slate-900 placeholder:text-slate-500"
            />
          </label>
          <select
            aria-label="Filter hospital status by city"
            value={cityFilter}
            onChange={(e) => setCityFilter(e.target.value)}
            className="min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-900"
          >
            <option value="">All Cities</option>
            {cities.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
      </div>

      {error && (
        <div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-2 border-y border-red-200 bg-red-50/70 px-3 py-2.5 text-xs text-red-900">
          <span>{error}</span>
          <button
            type="button"
            onClick={loadHospitalStatus}
            className="whitespace-nowrap shrink-0 font-semibold text-red-900 underline"
          >
            Retry
          </button>
        </div>
      )}

      {/* Dense Scannable Facility Grid */}
      {loading && hospitals.length === 0 ? (
        <div className="divide-y divide-slate-200" aria-busy="true" aria-label="Loading hospital bed status">
          {[0, 1, 2, 3].map((row) => (
            <div key={row} className="h-11 animate-pulse bg-slate-50/60" />
          ))}
        </div>
      ) : filteredHospitals.length === 0 ? (
        <div className="border-t border-slate-200 py-8 text-center">
          <p className="text-sm font-medium text-slate-700">No hospitals match your current filters.</p>
          <button
            type="button"
            onClick={() => {
              setBedTypeFilter("all");
              setCityFilter("");
              setSearchQuery("");
            }}
            className="mt-2 inline-flex min-h-[36px] items-center rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
          >
            Clear Filters
          </button>
        </div>
      ) : (
        <div className="overflow-x-auto border-t border-slate-200">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-xs font-semibold text-slate-600">
                <th className="py-2.5 pr-4">Hospital Facility</th>
                <th className="px-3 py-2.5 text-right">ICU</th>
                <th className="px-3 py-2.5 text-right">Oxygen</th>
                <th className="px-3 py-2.5 text-right">Ventilator</th>
                <th className="px-3 py-2.5 text-right">Pediatric</th>
                <th className="px-3 py-2.5">Capacity Status</th>
                <th className="py-2.5 pl-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {filteredHospitals.map((hospital) => {
                const tone = getAvailabilityTone(hospital);
                return (
                  <tr key={hospital.id} className="transition-colors hover:bg-slate-50/80">
                    <td className="py-2.5 pr-4">
                      <p className="font-semibold text-slate-950">{hospital.name}</p>
                      <p className="text-xs text-slate-600">
                        {hospital.city || "New Delhi"}
                        {hospital.priceRange ? ` · ${hospital.priceRange}` : ""}
                        {hospital.distance ? ` · ${hospital.distance} km` : ""}
                      </p>
                    </td>
                    <td className="px-3 py-2.5 text-right font-semibold text-slate-950 tabular-nums">
                      {hospital.icu ?? 0}
                    </td>
                    <td className="px-3 py-2.5 text-right font-semibold text-slate-950 tabular-nums">
                      {hospital.oxygen ?? 0}
                    </td>
                    <td className="px-3 py-2.5 text-right font-semibold text-slate-950 tabular-nums">
                      {hospital.ventilator ?? 0}
                    </td>
                    <td className="px-3 py-2.5 text-right font-semibold text-slate-950 tabular-nums">
                      {hospital.pediatric ?? 0}
                    </td>
                    <td className="px-3 py-2.5">
                      <span className={`text-xs font-semibold ${tone.textClass}`}>{tone.label}</span>
                    </td>
                    <td className="py-2.5 pl-3 text-right">
                      <Link
                        href="/beds"
                        className="whitespace-nowrap shrink-0 text-xs font-semibold text-teal-800 hover:underline"
                      >
                        Request Bed
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
