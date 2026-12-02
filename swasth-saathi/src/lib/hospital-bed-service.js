import { warnThrottled } from "./logger";

function normalizeBedCount(val, fallback = 0) {
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : fallback;
}

export function getHospitalBedApiConfig() {
  const apiUrl = (process.env.HOSPITAL_BED_API_URL || "").trim();
  const apiKey = (process.env.HOSPITAL_BED_API_KEY || "").trim();
  return {
    apiUrl,
    apiKey,
    urlConfigured: Boolean(apiUrl),
    apiKeyConfigured: Boolean(apiKey),
  };
}

export function classifyBedAvailabilityStatus(hospital) {
  const icu = normalizeBedCount(hospital?.icu, 0);
  const oxygen = normalizeBedCount(hospital?.oxygen, 0);
  const ventilator = normalizeBedCount(hospital?.ventilator, 0);
  const pediatric = normalizeBedCount(hospital?.pediatric, 0);
  const general = normalizeBedCount(hospital?.general, 0);
  const criticalTotal = icu + oxygen + ventilator + pediatric;

  if (icu >= 5 || oxygen >= 15 || criticalTotal >= 12) {
    return { status: "available", label: "Beds Available" };
  }
  if (criticalTotal > 0 || general > 0) {
    return { status: "limited", label: "Limited Capacity" };
  }
  return { status: "full", label: "At Full Capacity" };
}

export function normalizeExternalBedRecord(raw, index = 0) {
  if (!raw || typeof raw !== "object") return null;
  const name =
    raw.name ||
    raw.hospital_name ||
    raw.Hospital_Name ||
    raw.facility_name ||
    raw.facilityName ||
    raw.hospital;
  if (!name) return null;

  const city = raw.city || raw.district || raw.District || raw.City || "New Delhi";
  const state = raw.state || raw.State || "";
  const id = String(
    raw.id ||
      raw.hospital_id ||
      raw.hospitalId ||
      `ext-hosp-${index}-${String(name).toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 28)}`,
  );
  const updated = raw.staffUpdatedAt || raw.lastUpdated || raw.updated_at || raw.updatedAt || new Date().toISOString();

  const normalized = {
    id,
    name: String(name).trim(),
    city: String(city).trim(),
    state: String(state).trim(),
    address: String(raw.address || raw.Address || `${city}${state ? `, ${state}` : ""}`).trim(),
    lat: Number.isFinite(Number(raw.lat ?? raw.latitude)) ? Number(raw.lat ?? raw.latitude) : 28.6139,
    lng: Number.isFinite(Number(raw.lng ?? raw.longitude)) ? Number(raw.lng ?? raw.longitude) : 77.209,
    distance: Number.isFinite(Number(raw.distance)) ? Number(raw.distance) : 4.5,
    icu: normalizeBedCount(raw.icu ?? raw.icu_available ?? raw.icuAvailable ?? raw.icuBeds ?? raw.ICU),
    oxygen: normalizeBedCount(raw.oxygen ?? raw.oxygen_available ?? raw.oxygenAvailable ?? raw.oxygenBeds ?? raw.Oxygen),
    ventilator: normalizeBedCount(raw.ventilator ?? raw.ventilator_available ?? raw.ventilatorAvailable ?? raw.Ventilator),
    pediatric: normalizeBedCount(raw.pediatric ?? raw.pediatric_available ?? raw.pediatricAvailable ?? raw.Pediatric),
    general: normalizeBedCount(raw.general ?? raw.general_available ?? raw.generalAvailable ?? raw.generalBeds ?? raw.General),
    erWaitMinutes: Number.isFinite(Number(raw.erWaitMinutes ?? raw.er_wait_minutes))
      ? Math.max(0, Math.round(Number(raw.erWaitMinutes ?? raw.er_wait_minutes)))
      : null,
    priceRange:
      raw.priceRange ||
      raw.category ||
      (String(name).toLowerCase().includes("aiims") ||
      String(name).toLowerCase().includes("government") ||
      String(name).toLowerCase().includes("civil")
        ? "Government"
        : "Private"),
    lastUpdated: updated,
    staffUpdatedAt: updated,
    source: "external-api",
    accessibility: raw.accessibility || {
      ramp: raw.ramp ?? true,
      elevator: raw.elevator ?? true,
      wheelchairEntrance: raw.wheelchair_accessible ?? raw.wheelchairEntrance ?? true,
      accessibleParking: raw.accessible_parking ?? raw.accessibleParking ?? true,
      source: raw.accessibilitySource || "external-api",
      lastVerified: raw.accessibilityLastVerified || new Date().toISOString().slice(0, 10),
    },
  };

  const availability = classifyBedAvailabilityStatus(normalized);
  return {
    ...normalized,
    availabilityStatus: availability.status,
    availabilityLabel: availability.label,
  };
}

export async function fetchExternalHospitalBedFeed({ timeoutMs = 7000 } = {}) {
  const { apiUrl, apiKey, urlConfigured, apiKeyConfigured } = getHospitalBedApiConfig();
  if (!urlConfigured) {
    return {
      ok: false,
      configured: false,
      apiKeyConfigured,
      statusCode: null,
      upstreamStatus: apiKeyConfigured ? "internal-live-hms" : "unconfigured",
      hospitals: [],
      fetchedAt: new Date().toISOString(),
    };
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(apiUrl);
  } catch {
    return {
      ok: false,
      configured: true,
      apiKeyConfigured,
      statusCode: null,
      upstreamStatus: "invalid-url",
      hospitals: [],
      fetchedAt: new Date().toISOString(),
    };
  }

  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    return {
      ok: false,
      configured: true,
      apiKeyConfigured,
      statusCode: null,
      upstreamStatus: "invalid-url",
      hospitals: [],
      fetchedAt: new Date().toISOString(),
    };
  }

  if (apiKey && parsedUrl.hostname.includes("data.gov.in") && !parsedUrl.searchParams.has("api-key")) {
    parsedUrl.searchParams.set("api-key", apiKey);
    if (!parsedUrl.searchParams.has("format")) parsedUrl.searchParams.set("format", "json");
  }

  const headers = {
    Accept: "application/json",
    ...(apiKey ? { Authorization: `Bearer ${apiKey}`, "x-api-key": apiKey } : {}),
  };

  try {
    const upstream = await fetch(parsedUrl.toString(), {
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!upstream.ok) {
      return {
        ok: false,
        configured: true,
        apiKeyConfigured,
        statusCode: upstream.status,
        upstreamStatus: upstream.status,
        hospitals: [],
        fetchedAt: new Date().toISOString(),
      };
    }

    const payload = await upstream.json().catch(() => null);
    const rawList = Array.isArray(payload)
      ? payload
      : (payload?.hospitals || payload?.records || payload?.data || payload?.results || payload?.facilities || []);

    const hospitals = Array.isArray(rawList)
      ? rawList.map((entry, idx) => normalizeExternalBedRecord(entry, idx)).filter(Boolean)
      : [];

    return {
      ok: hospitals.length > 0,
      configured: true,
      apiKeyConfigured,
      statusCode: upstream.status,
      upstreamStatus: upstream.status,
      hospitals,
      fetchedAt: new Date().toISOString(),
    };
  } catch (error) {
    warnThrottled("hosp-bed-svc-err", 300_000, "External hospital bed API error:", error?.name || "provider error");
    return {
      ok: false,
      configured: true,
      apiKeyConfigured,
      statusCode: null,
      upstreamStatus: "unreachable",
      hospitals: [],
      fetchedAt: new Date().toISOString(),
    };
  }
}

export function buildDashboardBedSummary(hospitals = []) {
  return hospitals.reduce(
    (acc, h) => {
      const status = classifyBedAvailabilityStatus(h).status;
      acc.hospitalCount += 1;
      if (status === "available") acc.availableHospitals += 1;
      else if (status === "limited") acc.limitedHospitals += 1;
      else acc.fullHospitals += 1;
      acc.icu += normalizeBedCount(h.icu);
      acc.oxygen += normalizeBedCount(h.oxygen);
      acc.ventilator += normalizeBedCount(h.ventilator);
      acc.pediatric += normalizeBedCount(h.pediatric);
      acc.general += normalizeBedCount(h.general);
      return acc;
    },
    {
      hospitalCount: 0,
      availableHospitals: 0,
      limitedHospitals: 0,
      fullHospitals: 0,
      icu: 0,
      oxygen: 0,
      ventilator: 0,
      pediatric: 0,
      general: 0,
    },
  );
}

export async function fetchHospitalBedAvailability({ timeoutMs = 7000 } = {}) {
  const feed = await fetchExternalHospitalBedFeed({ timeoutMs });
  return {
    ...feed,
    summary: buildDashboardBedSummary(feed.hospitals),
  };
}
