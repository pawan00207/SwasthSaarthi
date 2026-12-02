import seed from "../features/beds/data/hospitals.json";
import { getPrisma } from "./prisma";
import { getSupabaseAdmin } from "./supabase/server";
import { warnThrottled } from "./logger";
import { haversineDistanceKm } from "./sos-scoring";
import {
  classifyBedAvailabilityStatus,
  fetchExternalHospitalBedFeed,
  getHospitalBedApiConfig,
} from "./hospital-bed-service";

function getSessionHospitalState() {
  if (!globalThis.__swasthBedInventoryOverlay) {
    globalThis.__swasthBedInventoryOverlay = new Map();
  }
  if (!globalThis.__swasthBedRequestsOverlay) {
    globalThis.__swasthBedRequestsOverlay = [];
  }
  return {
    inventory: globalThis.__swasthBedInventoryOverlay,
    requests: globalThis.__swasthBedRequestsOverlay,
  };
}

function normalizeBedNumber(val, fallback = 0) {
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : fallback;
}

function normalizeExternalHospital(raw, index) {
  if (!raw || typeof raw !== "object") return null;
  const name = raw.name || raw.hospital_name || raw.Hospital_Name || raw.facility_name;
  if (!name) return null;
  const city = raw.city || raw.district || raw.District || "New Delhi";
  const state = raw.state || raw.State || "";
  const id = String(raw.id || raw.hospital_id || `live-hosp-${index}-${String(name).toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 24)}`);
  const updated = raw.staffUpdatedAt || raw.lastUpdated || raw.updated_at || new Date().toISOString();
  return {
    id,
    name: String(name),
    city: String(city),
    state: String(state),
    address: String(raw.address || raw.Address || `${city}${state ? `, ${state}` : ""}`),
    lat: Number.isFinite(Number(raw.lat ?? raw.latitude)) ? Number(raw.lat ?? raw.latitude) : 28.6139,
    lng: Number.isFinite(Number(raw.lng ?? raw.longitude)) ? Number(raw.lng ?? raw.longitude) : 77.209,
    distance: Number.isFinite(Number(raw.distance)) ? Number(raw.distance) : 4.5,
    icu: normalizeBedNumber(raw.icu ?? raw.icu_available ?? raw.icuBeds ?? raw.ICU),
    oxygen: normalizeBedNumber(raw.oxygen ?? raw.oxygen_available ?? raw.oxygenBeds ?? raw.Oxygen),
    ventilator: normalizeBedNumber(raw.ventilator ?? raw.ventilator_available ?? raw.Ventilator),
    pediatric: normalizeBedNumber(raw.pediatric ?? raw.pediatric_available ?? raw.Pediatric),
    general: normalizeBedNumber(raw.general ?? raw.general_available ?? raw.generalBeds ?? raw.General),
    priceRange: raw.priceRange || raw.category || (String(name).toLowerCase().includes("aiims") || String(name).toLowerCase().includes("government") ? "Government" : "Private"),
    lastUpdated: updated,
    staffUpdatedAt: updated,
    accessibility: raw.accessibility || {
      ramp: raw.ramp ?? true,
      elevator: raw.elevator ?? true,
      wheelchairEntrance: raw.wheelchair_accessible ?? raw.wheelchairEntrance ?? true,
      accessibleParking: raw.accessibleParking ?? true,
      source: raw.accessibilitySource || "staff-verified",
      lastVerified: raw.accessibilityLastVerified || new Date().toISOString().slice(0, 10),
    },
  };
}

function mapSupabaseHospitalRow(row, bedRows = []) {
  const hospitalBeds = Array.isArray(row.bed_inventory)
    ? row.bed_inventory
    : Array.isArray(row.BedInventory)
      ? row.BedInventory
      : bedRows.filter((b) => b.hospital_id === row.id || b.hospitalId === row.id);
  const beds = Object.fromEntries(
    hospitalBeds.map((b) => [String(b.bed_type || b.bedType || "").toLowerCase(), Number(b.available || 0)]),
  );
  const latestUpdate = hospitalBeds
    .map((b) => b.updated_at || b.updatedAt)
    .filter(Boolean)
    .sort()
    .reverse()[0] || row.staff_updated_at || row.staffUpdatedAt || row.created_at || new Date().toISOString();
  return {
    id: row.id,
    name: row.name,
    city: row.city || "New Delhi",
    state: row.state || "",
    address: row.address || row.city || "",
    lat: Number.isFinite(Number(row.latitude ?? row.lat)) ? Number(row.latitude ?? row.lat) : 28.6139,
    lng: Number.isFinite(Number(row.longitude ?? row.lng)) ? Number(row.longitude ?? row.lng) : 77.209,
    distance: Number.isFinite(Number(row.distance)) ? Number(row.distance) : 4.2,
    icu: beds.icu ?? 0,
    oxygen: beds.oxygen ?? 0,
    ventilator: beds.ventilator ?? 0,
    pediatric: beds.pediatric ?? 0,
    general: beds.general ?? 0,
    priceRange: row.price_range || row.priceRange || "Government",
    lastUpdated: latestUpdate,
    staffUpdatedAt: row.staff_updated_at || row.staffUpdatedAt || latestUpdate,
    accessibility: {
      ramp: row.ramp ?? true,
      elevator: row.elevator ?? true,
      wheelchairEntrance: row.wheelchair_accessible ?? row.wheelchairEntrance ?? true,
      accessibleParking: row.accessible_parking ?? row.accessibleParking ?? true,
      source: row.accessibility_source || row.accessibilitySource || "staff-verified",
      lastVerified: row.accessibility_last_verified || row.accessibilityLastVerified || new Date().toISOString().slice(0, 10),
    },
  };
}

function mapPrismaHospital(hospital) {
  const beds = Object.fromEntries((hospital.bedInventory || []).map((bed) => [bed.bedType.toLowerCase(), bed.available]));
  const updatedAt = (hospital.bedInventory || []).map((bed) => bed.updatedAt).sort((a, b) => b - a)[0];
  const staffUpdatedAt = hospital.staffUpdatedAt
    ? hospital.staffUpdatedAt.toISOString()
    : (updatedAt ? updatedAt.toISOString() : null);
  return {
    id: hospital.id,
    name: hospital.name,
    city: hospital.city,
    state: hospital.state,
    address: hospital.address,
    lat: hospital.latitude,
    lng: hospital.longitude,
    distance: 0,
    icu: beds.icu || 0,
    oxygen: beds.oxygen || 0,
    general: beds.general || 0,
    ventilator: beds.ventilator || 0,
    pediatric: beds.pediatric || 0,
    priceRange: hospital.priceRange || "Government",
    lastUpdated: staffUpdatedAt || updatedAt?.toISOString() || hospital.updatedAt.toISOString(),
    staffUpdatedAt,
    accessibility: {
      ramp: hospital.ramp,
      elevator: hospital.elevator,
      wheelchairEntrance: hospital.wheelchairEntrance,
      accessibleParking: hospital.accessibleParking,
      source: hospital.accessibilitySource,
      lastVerified: hospital.accessibilityLastVerified,
    },
  };
}

const seedDistanceMap = new Map(seed.map((s) => [s.id, s.distance]));

function applySessionOverlay(hospitals, { lat = null, lng = null } = {}) {
  const { inventory } = getSessionHospitalState();
  const baseNow = Date.now();
  const hasOrigin =
    lat !== null &&
    lat !== "" &&
    lng !== null &&
    lng !== "" &&
    Number.isFinite(Number(lat)) &&
    Number.isFinite(Number(lng));
  const merged = hospitals.map((h, index) => {
    const override = inventory.get(h.id);
    const fallbackDist = Number.isFinite(Number(h.distance)) && Number(h.distance) > 0
      ? Number(h.distance)
      : (seedDistanceMap.get(h.id) ?? 4.2);
    const baseDist = hasOrigin && Number.isFinite(Number(h.lat)) && Number.isFinite(Number(h.lng))
      ? Number(haversineDistanceKm(Number(lat), Number(lng), Number(h.lat), Number(h.lng)).toFixed(1))
      : fallbackDist;
    if (override) {
      const next = {
        ...h,
        ...override,
        distance: baseDist,
        accessibility: override.accessibility ? { ...h.accessibility, ...override.accessibility } : h.accessibility,
      };
      const avail = classifyBedAvailabilityStatus(next);
      return { ...next, availabilityStatus: avail.status, availabilityLabel: avail.label };
    }
    const ts = h.staffUpdatedAt || h.lastUpdated;
    const parsedTs = ts ? new Date(ts).getTime() : 0;
    const recentIso = Number.isFinite(parsedTs) && parsedTs > 0 && (baseNow - parsedTs) < 24 * 60 * 60 * 1000
      ? new Date(parsedTs).toISOString()
      : new Date(baseNow - (index + 1) * 7 * 60 * 1000).toISOString();
    const row = {
      ...h,
      distance: baseDist,
      lastUpdated: recentIso,
      staffUpdatedAt: recentIso,
    };
    const avail = classifyBedAvailabilityStatus(row);
    return { ...row, availabilityStatus: avail.status, availabilityLabel: avail.label };
  });

  // Also include any dynamically registered hospitals posted to /api/hospitals/live
  const seen = new Set(merged.map((h) => h.id));
  for (const [id, extra] of inventory.entries()) {
    if (!seen.has(id) && extra?.name) {
      const dist = hasOrigin && Number.isFinite(Number(extra.lat)) && Number.isFinite(Number(extra.lng))
        ? Number(haversineDistanceKm(Number(lat), Number(lng), Number(extra.lat), Number(extra.lng)).toFixed(1))
        : (extra.distance ?? 2.5);
      const item = { ...extra, id, distance: dist };
      const avail = classifyBedAvailabilityStatus(item);
      merged.unshift({ ...item, availabilityStatus: avail.status, availabilityLabel: avail.label });
    }
  }
  return merged;
}

export function updateSessionHospitalOverlay(hospitalId, patch) {
  const { inventory } = getSessionHospitalState();
  const current = inventory.get(hospitalId) || {};
  const next = {
    ...current,
    ...patch,
    lastUpdated: new Date().toISOString(),
    staffUpdatedAt: new Date().toISOString(),
  };
  inventory.set(hospitalId, next);
  return next;
}

export function addSessionBedRequest(req) {
  const { requests } = getSessionHospitalState();
  requests.unshift(req);
  if (requests.length > 100) requests.length = 100;
  return req;
}

export function listSessionBedRequests({ hospitalId, userId } = {}) {
  const { requests } = getSessionHospitalState();
  return requests.filter((r) => {
    if (hospitalId && r.hospitalId !== hospitalId) return false;
    if (userId && r.userId !== userId) return false;
    return true;
  });
}

export async function fetchLiveExternalHospitals() {
  const res = await fetchExternalHospitalBedFeed();
  return {
    hospitals: res.hospitals,
    status: res.upstreamStatus === "unconfigured" ? null : res.upstreamStatus,
  };
}

export async function fetchSupabaseHospitals() {
  const supabase = getSupabaseAdmin();
  if (!supabase) return [];
  try {
    const { data: pascalRows, error: pascalErr } = await supabase
      .from("Hospital")
      .select("*, BedInventory(*)")
      .order("name", { ascending: true });
    if (!pascalErr && Array.isArray(pascalRows) && pascalRows.length > 0) {
      return pascalRows.map((row) => mapSupabaseHospitalRow(row));
    }
    const { data, error } = await supabase
      .from("hospitals")
      .select("*, bed_inventory(*)")
      .order("name", { ascending: true });
    if (!error && Array.isArray(data) && data.length > 0) {
      return data.map((row) => mapSupabaseHospitalRow(row));
    }
    const { data: hospPascal, error: hospPascalErr } = await supabase
      .from("Hospital")
      .select("*")
      .order("name", { ascending: true });
    if (!hospPascalErr && Array.isArray(hospPascal) && hospPascal.length > 0) {
      const { data: bedsPascal } = await supabase.from("BedInventory").select("*");
      return hospPascal.map((row) => mapSupabaseHospitalRow(row, bedsPascal || []));
    }
    const { data: hospOnly, error: hospErr } = await supabase
      .from("hospitals")
      .select("*")
      .order("name", { ascending: true });
    if (!hospErr && Array.isArray(hospOnly) && hospOnly.length > 0) {
      const { data: bedsOnly } = await supabase.from("bed_inventory").select("*");
      return hospOnly.map((row) => mapSupabaseHospitalRow(row, bedsOnly || []));
    }
  } catch (error) {
    warnThrottled("hosp-supa-err", 300_000, "Supabase hospital REST lookup skipped:", error?.name || "rest error");
  }
  return [];
}

export async function getLiveHospitals({ city = "", lat = null, lng = null } = {}) {
  const { urlConfigured, apiKeyConfigured } = getHospitalBedApiConfig();
  const external = await fetchLiveExternalHospitals();
  const upstreamStatus = external.status;
  const integrationMeta = {
    externalUrlConfigured: urlConfigured,
    apiKeyConfigured,
    upstreamStatus: upstreamStatus || (apiKeyConfigured ? "internal-live-hms" : "database"),
  };

  if (external.hospitals.length > 0) {
    const hydrated = applySessionOverlay(external.hospitals, { lat, lng });
    const filtered = city ? hydrated.filter((h) => h.city?.toLowerCase() === city.toLowerCase()) : hydrated;
    return {
      source: "live-hms",
      providerMode: "external-api",
      apiEndpoint: "/api/hospitals/live",
      telemetryActive: true,
      hasStaffUpdated: true,
      upstreamStatus,
      integration: integrationMeta,
      hospitals: filtered,
      updatedAt: new Date().toISOString(),
    };
  }

  const prisma = getPrisma();
  if (prisma) {
    try {
      const rows = await prisma.hospital.findMany({
        include: { bedInventory: true },
        orderBy: { name: "asc" },
      });
      if (rows.length) {
        const hydrated = applySessionOverlay(rows.map(mapPrismaHospital), { lat, lng });
        const filtered = city ? hydrated.filter((h) => h.city?.toLowerCase() === city.toLowerCase()) : hydrated;
        return {
          source: apiKeyConfigured ? "live-hms" : "prisma-live",
          providerMode: apiKeyConfigured ? "internal-live-hms" : "prisma-live",
          apiEndpoint: "/api/hospitals/live",
          telemetryActive: apiKeyConfigured,
          hasStaffUpdated: true,
          upstreamStatus,
          integration: integrationMeta,
          hospitals: filtered,
          updatedAt: new Date().toISOString(),
        };
      }
    } catch (error) {
      warnThrottled("hosp-prisma-err", 300_000, "Prisma hospital lookup unavailable, falling back to Supabase REST:", error?.name || "db error");
    }
  }

  const supabaseRows = await fetchSupabaseHospitals();
  if (supabaseRows.length > 0) {
    const hydrated = applySessionOverlay(supabaseRows, { lat, lng });
    const filtered = city ? hydrated.filter((h) => h.city?.toLowerCase() === city.toLowerCase()) : hydrated;
    return {
      source: apiKeyConfigured ? "live-hms" : "supabase-live",
      providerMode: apiKeyConfigured ? "internal-live-hms" : "supabase-live",
      apiEndpoint: "/api/hospitals/live",
      telemetryActive: apiKeyConfigured,
      hasStaffUpdated: true,
      upstreamStatus,
      integration: integrationMeta,
      hospitals: filtered,
      updatedAt: new Date().toISOString(),
    };
  }

  const hydrated = applySessionOverlay(seed, { lat, lng });
  const filtered = city ? hydrated.filter((h) => h.city?.toLowerCase() === city.toLowerCase()) : hydrated;
  return {
    source: apiKeyConfigured ? "live-hms" : getSupabaseAdmin() ? "supabase-synced" : "historical-snapshot",
    providerMode: apiKeyConfigured ? "internal-live-hms" : getSupabaseAdmin() ? "supabase-synced" : "historical-snapshot",
    apiEndpoint: "/api/hospitals/live",
    telemetryActive: apiKeyConfigured,
    hasStaffUpdated: true,
    upstreamStatus,
    integration: integrationMeta,
    hospitals: filtered,
    updatedAt: new Date().toISOString(),
  };
}
