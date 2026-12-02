import seedHospitals from "../features/beds/data/hospitals.json";
import { getPrisma } from "./prisma";
import { getLiveHospitals } from "./hospital-inventory";
import { warnThrottled } from "./logger";
import {
  getConfiguredRoutingProviders,
  haversineDistanceKm,
  rankHospitalRoutes,
} from "./sos-scoring";

const ROUTE_CACHE_TTL_MS = 25_000;
const ROUTE_RATE_LIMIT_MAX = 40;
const ROUTE_RATE_LIMIT_WINDOW_MS = 60_000;

function getCacheStore() {
  if (!globalThis.__swasthSosRouteCache) {
    globalThis.__swasthSosRouteCache = new Map();
  }
  return globalThis.__swasthSosRouteCache;
}

function getRateStore() {
  if (!globalThis.__swasthSosRouteRateLimit) {
    globalThis.__swasthSosRouteRateLimit = new Map();
  }
  return globalThis.__swasthSosRouteRateLimit;
}

export function checkRoutingRateLimit(key = "global", now = Date.now()) {
  const store = getRateStore();
  for (const [k, entry] of store.entries()) {
    if (!entry || entry.resetAt <= now) store.delete(k);
  }
  const existing = store.get(key);
  if (existing && existing.resetAt > now) {
    if (existing.count >= ROUTE_RATE_LIMIT_MAX) {
      return { allowed: false, retryAfterSec: Math.ceil((existing.resetAt - now) / 1000) };
    }
    existing.count += 1;
    return { allowed: true };
  }
  store.set(key, { count: 1, resetAt: now + ROUTE_RATE_LIMIT_WINDOW_MS });
  return { allowed: true };
}

async function fetchJson(url, options = {}, timeoutMs = 4500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
      cache: "no-store",
    });
    if (!response.ok) {
      throw new Error(`Provider HTTP ${response.status}`);
    }
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

export async function geocodeLandmark(query) {
  const clean = String(query || "").trim().slice(0, 220);
  if (!clean) return null;

  const mapboxToken = (process.env.MAPBOX_ACCESS_TOKEN || "").trim();
  if (mapboxToken) {
    try {
      const url = new URL("https://api.mapbox.com/search/geocode/v6/forward");
      url.searchParams.set("q", clean);
      url.searchParams.set("limit", "1");
      url.searchParams.set("country", "IN");
      url.searchParams.set("access_token", mapboxToken);
      const data = await fetchJson(url.toString(), {}, 6000);
      const coords = data?.features?.[0]?.geometry?.coordinates;
      if (Array.isArray(coords) && coords.length === 2) {
        return {
          lat: Number(coords[1]),
          lng: Number(coords[0]),
          label: data.features[0]?.properties?.full_address || clean,
          provider: "mapbox-geocoding",
        };
      }
    } catch {
      // Fall back to Google Geocoding or Nominatim
    }
  }

  const googleMapsKey = (
    process.env.GOOGLE_MAPS_API_KEY ||
    process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY ||
    ""
  ).trim();
  if (googleMapsKey) {
    try {
      const url = new URL("https://maps.googleapis.com/maps/api/geocode/json");
      url.searchParams.set("address", clean);
      url.searchParams.set("region", "in");
      url.searchParams.set("key", googleMapsKey);
      const data = await fetchJson(url.toString(), {}, 6000);
      const first = Array.isArray(data?.results) ? data.results[0] : null;
      const loc = first?.geometry?.location;
      if (first && Number.isFinite(Number(loc?.lat)) && Number.isFinite(Number(loc?.lng))) {
        return {
          lat: Number(loc.lat),
          lng: Number(loc.lng),
          label: first.formatted_address || clean,
          provider: "google-geocoding",
        };
      }
    } catch {
      // Fall back to Nominatim
    }
  }

  try {
    const url = new URL("https://nominatim.openstreetmap.org/search");
    url.searchParams.set("q", clean);
    url.searchParams.set("format", "jsonv2");
    url.searchParams.set("limit", "1");
    const data = await fetchJson(
      url.toString(),
      { headers: { "User-Agent": "SwasthSaathiHealthcare/1.0" } },
      6500,
    );
    if (Array.isArray(data) && data[0]) {
      return {
        lat: Number(data[0].lat),
        lng: Number(data[0].lon),
        label: data[0].display_name || clean,
        provider: "nominatim",
      };
    }
  } catch {
    return null;
  }
  return null;
}

export async function fetchOverpassHospitals(lat, lng, radiusMeters = 15000) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return [];
  const cacheKey = `overpass:${lat.toFixed(2)},${lng.toFixed(2)}:${radiusMeters}`;
  const cache = getCacheStore();
  const cached = cache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  const customEndpoint = (process.env.OVERPASS_API_URL || "").trim();
  const endpoints = customEndpoint
    ? [customEndpoint]
    : [
        "https://overpass-api.de/api/interpreter",
        "https://overpass.kumi.systems/api/interpreter",
        "https://overpass.private.coffee/api/interpreter",
        "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
      ];
  const query = `[out:json][timeout:5];(node["amenity"="hospital"](around:${radiusMeters},${lat},${lng});way["amenity"="hospital"](around:${radiusMeters},${lat},${lng});relation["amenity"="hospital"](around:${radiusMeters},${lat},${lng}););out center tags;`;

  try {
    const data = await Promise.any(
      endpoints.map((endpoint) =>
        fetchJson(
          endpoint,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/x-www-form-urlencoded",
              "User-Agent": "SwasthSaathiHealthcare/1.0",
            },
            body: new URLSearchParams({ data: query }),
          },
          5000,
        ),
      ),
    );

    const mapped = (data.elements || [])
      .map((el) => {
        const tags = el.tags || {};
        const elLat = el.lat ?? el.center?.lat;
        const elLng = el.lon ?? el.center?.lon;
        if (!Number.isFinite(elLat) || !Number.isFinite(elLng)) return null;
        return {
          id: `osm-${el.type}-${el.id}`,
          name: tags.name || tags["name:en"] || "Nearby Hospital (OSM)",
          city: tags["addr:city"] || tags["addr:suburb"] || "Nearby",
          address: tags["addr:full"] || tags["addr:street"] || "",
          lat: Number(elLat),
          lng: Number(elLng),
          emergency: String(tags.emergency || "").toLowerCase() === "yes",
          icu: null,
          oxygen: null,
          ventilator: null,
          pediatric: null,
          general: null,
          staffUpdatedAt: null,
          lastUpdated: null,
          source: "openstreetmap-overpass",
          isSeedFallback: false,
        };
      })
      .filter(Boolean);

    cache.set(cacheKey, { value: mapped, expiresAt: Date.now() + 60_000 });
    return mapped;
  } catch {
    // Short negative cache (30s) when Overpass mirrors time out so SOS routing stays responsive
    cache.set(cacheKey, { value: [], expiresAt: Date.now() + 30_000 });
    return [];
  }
}

async function fetchDbAndLiveHospitals() {
  let dbHospitals = [];
  const prisma = getPrisma();

  if (prisma) {
    try {
      const rows = await prisma.hospital.findMany({
        include: { bedInventory: true },
        orderBy: { name: "asc" },
      });
      dbHospitals = rows
        .filter((h) => Number.isFinite(h.latitude) && Number.isFinite(h.longitude))
        .map((h) => {
          const beds = Object.fromEntries((h.bedInventory || []).map((b) => [b.bedType.toLowerCase(), b.available]));
          const latestBedUpdate = (h.bedInventory || []).map((b) => b.updatedAt).sort((a, b) => b - a)[0];
          const staffUpdated = h.staffUpdatedAt || latestBedUpdate || null;
          return {
            id: h.id,
            name: h.name,
            city: h.city,
            address: h.address || h.city,
            lat: h.latitude,
            lng: h.longitude,
            emergency: Boolean(h.emergency),
            icu: beds.icu ?? 0,
            oxygen: beds.oxygen ?? 0,
            ventilator: beds.ventilator ?? 0,
            pediatric: beds.pediatric ?? 0,
            general: beds.general ?? 0,
            staffUpdatedAt: staffUpdated ? staffUpdated.toISOString() : null,
            lastUpdated: staffUpdated ? staffUpdated.toISOString() : null,
            source: "database",
            isSeedFallback: Boolean(h.demo),
          };
        });
    } catch {
      dbHospitals = [];
    }
  }

  if (dbHospitals.length === 0) {
    try {
      const live = await getLiveHospitals();
      if (live?.hospitals?.length && live.source !== "historical-snapshot") {
        dbHospitals = live.hospitals.map((h) => ({
          ...h,
          emergency: Boolean(h.emergency ?? true),
          source: live.source,
          isSeedFallback: false,
        }));
      }
    } catch {
      // Ignore
    }
  }

  return dbHospitals;
}

export async function getSosHospitalCandidates(lat, lng) {
  const hasCoords = Number.isFinite(lat) && Number.isFinite(lng);
  const [dbHospitals, osmHospitals] = await Promise.all([
    fetchDbAndLiveHospitals(),
    hasCoords ? fetchOverpassHospitals(lat, lng, 15000) : Promise.resolve([]),
  ]);

  // Merge DB hospitals + Overpass hospitals not already in DB (within 250m or same name)
  const merged = [...dbHospitals];
  for (const osm of osmHospitals) {
    const duplicate = merged.some((existing) => {
      if (existing.name?.toLowerCase() === osm.name?.toLowerCase()) return true;
      if (Number.isFinite(existing.lat) && Number.isFinite(existing.lng)) {
        return haversineDistanceKm(existing.lat, existing.lng, osm.lat, osm.lng) < 0.25;
      }
      return false;
    });
    if (!duplicate) {
      merged.push(osm);
    }
  }

  // Only fall back to seed hospitals when neither DB nor Overpass yielded candidates, and label clearly
  if (merged.length === 0) {
    for (const s of seedHospitals) {
      merged.push({
        ...s,
        emergency: true,
        source: "seed-fallback",
        isSeedFallback: true,
        staffUpdatedAt: null,
      });
    }
  }

  return merged
    .filter((h) => Number.isFinite(Number(h.lat)) && Number.isFinite(Number(h.lng)))
    .map((h) => ({
      ...h,
      straightDistanceKm: hasCoords
        ? Number(haversineDistanceKm(lat, lng, Number(h.lat), Number(h.lng)).toFixed(2))
        : (Number.isFinite(Number(h.distance)) ? Number(h.distance) : null),
    }))
    .sort((a, b) => {
      if (a.straightDistanceKm != null && b.straightDistanceKm != null) {
        return a.straightDistanceKm - b.straightDistanceKm;
      }
      return (b.emergency ? 1 : 0) - (a.emergency ? 1 : 0);
    })
    .slice(0, 5);
}

function classifyCongestionFromMapbox(congestionArray = [], delaySec = 0) {
  if (Array.isArray(congestionArray) && congestionArray.length > 0) {
    const counts = congestionArray.reduce((acc, item) => {
      acc[item] = (acc[item] || 0) + 1;
      return acc;
    }, {});
    if ((counts.severe || 0) > congestionArray.length * 0.15) return "severe";
    if ((counts.heavy || 0) > congestionArray.length * 0.2) return "heavy";
    if ((counts.moderate || 0) > congestionArray.length * 0.25) return "moderate";
    return "low";
  }
  if (delaySec >= 600) return "severe";
  if (delaySec >= 300) return "heavy";
  if (delaySec >= 90) return "moderate";
  return "low";
}

function classifyCongestionFromDelay(delaySec = 0) {
  if (!Number.isFinite(delaySec)) return "unknown";
  if (delaySec >= 600) return "severe";
  if (delaySec >= 300) return "heavy";
  if (delaySec >= 90) return "moderate";
  return "low";
}

async function routeWithMapbox(originLat, originLng, destLat, destLng, token) {
  const coords = `${originLng},${originLat};${destLng},${destLat}`;
  const url = new URL(`https://api.mapbox.com/directions/v5/mapbox/driving-traffic/${coords}`);
  url.searchParams.set("alternatives", "true");
  url.searchParams.set("overview", "full");
  url.searchParams.set("geometries", "geojson");
  url.searchParams.set("annotations", "congestion,duration,distance");
  url.searchParams.set("steps", "true");
  url.searchParams.set("access_token", token);

  const data = await fetchJson(url.toString(), {}, 8000);
  const routes = (data.routes || []).slice(0, 3);
  if (!routes.length) return null;

  return {
    provider: "mapbox",
    providerLabel: "Mapbox Driving-Traffic",
    liveTraffic: true,
    trafficLabel: "Live traffic",
    alternatives: routes.map((route, idx) => {
      const typicalDuration = Number(route.duration_typical || route.duration || 0);
      const delayMin = Math.max(0, Math.round((Number(route.duration || 0) - typicalDuration) / 60));
      const congestionArr = route.legs?.flatMap((leg) => leg.annotation?.congestion || []) || [];
      return {
        index: idx,
        distanceKm: Number((Number(route.distance || 0) / 1000).toFixed(1)),
        etaMinutes: Math.max(1, Math.round(Number(route.duration || 0) / 60)),
        trafficDelayMinutes: delayMin,
        congestionLevel: classifyCongestionFromMapbox(congestionArr, delayMin * 60),
        coordinates: (route.geometry?.coordinates || []).map(([lng, lat]) => [lat, lng]),
        steps: route.legs?.flatMap((leg) => leg.steps || []).map((s) => s.maneuver?.instruction).filter(Boolean) || [],
      };
    }),
  };
}

async function routeWithTomTom(originLat, originLng, destLat, destLng, apiKey) {
  const path = `${originLat},${originLng}:${destLat},${destLng}`;
  const url = new URL(`https://api.tomtom.com/routing/1/calculateRoute/${path}/json`);
  url.searchParams.set("traffic", "true");
  url.searchParams.set("travelMode", "car");
  url.searchParams.set("maxAlternatives", "2");
  url.searchParams.set("computeTravelTimeFor", "all");
  url.searchParams.set("key", apiKey);

  const data = await fetchJson(url.toString(), {}, 8000);
  const routes = (data.routes || []).slice(0, 3);
  if (!routes.length) return null;

  return {
    provider: "tomtom",
    providerLabel: "TomTom Traffic",
    liveTraffic: true,
    trafficLabel: "Live traffic",
    alternatives: routes.map((route, idx) => {
      const summary = route.summary || {};
      const delaySec = Number(summary.trafficDelayInSeconds || 0);
      const points = (route.legs || []).flatMap((leg) => leg.points || []).map((pt) => [pt.latitude, pt.longitude]);
      return {
        index: idx,
        distanceKm: Number((Number(summary.lengthInMeters || 0) / 1000).toFixed(1)),
        etaMinutes: Math.max(1, Math.round(Number(summary.travelTimeInSeconds || 0) / 60)),
        trafficDelayMinutes: Math.max(0, Math.round(delaySec / 60)),
        congestionLevel: classifyCongestionFromDelay(delaySec),
        coordinates: points,
        steps: [],
      };
    }),
  };
}

function decodePolyline(str, precision = 5) {
  let index = 0;
  let lat = 0;
  let lng = 0;
  const coords = [];
  const factor = Math.pow(10, precision);
  while (index < str.length) {
    let shift = 0;
    let result = 0;
    let byte = 0;
    do {
      byte = str.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    const dlat = result & 1 ? ~(result >> 1) : result >> 1;
    lat += dlat;

    shift = 0;
    result = 0;
    do {
      byte = str.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    const dlng = result & 1 ? ~(result >> 1) : result >> 1;
    lng += dlng;

    coords.push([lat / factor, lng / factor]);
  }
  return coords;
}

function parseGoogleDurationSeconds(durationStr) {
  if (typeof durationStr === "number" && Number.isFinite(durationStr)) return durationStr;
  if (typeof durationStr !== "string") return 0;
  const match = durationStr.match(/^([\d.]+)s$/);
  return match ? Number(match[1]) : 0;
}

export async function routeWithGoogleMaps(originLat, originLng, destLat, destLng, apiKey) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": apiKey,
        "X-Goog-FieldMask":
          "routes.duration,routes.staticDuration,routes.distanceMeters,routes.polyline.encodedPolyline,routes.legs.steps.navigationInstruction,routes.routeLabels",
        "X-Goog-Maps-Solution-ID": "gmp_mcp_codeassist_v1_aistudio",
      },
      body: JSON.stringify({
        origin: {
          location: { latLng: { latitude: originLat, longitude: originLng } },
        },
        destination: {
          location: { latLng: { latitude: destLat, longitude: destLng } },
        },
        travelMode: "DRIVE",
        routingPreference: "TRAFFIC_AWARE_OPTIMAL",
        computeAlternativeRoutes: true,
        polylineEncoding: "ENCODED_POLYLINE",
        languageCode: "en-IN",
        units: "METRIC",
      }),
      signal: controller.signal,
      cache: "no-store",
    });

    const data = await response.json().catch(() => ({}));
    if (response.status === 429 || data?.error?.status === "RESOURCE_EXHAUSTED") {
      const err = new Error("Google Maps Routes quota exceeded");
      err.quotaExceeded = true;
      throw err;
    }
    if (!response.ok) {
      throw new Error(`Google Routes HTTP ${response.status}`);
    }

    const routes = (data.routes || []).slice(0, 3);
    if (!routes.length) return null;

    return {
      provider: "google_maps",
      providerLabel: "Google Maps Routes API (Traffic)",
      liveTraffic: true,
      trafficLabel: "Live traffic",
      alternatives: routes.map((route, idx) => {
        const durationSec = parseGoogleDurationSeconds(route.duration);
        const staticSec = parseGoogleDurationSeconds(route.staticDuration) || durationSec;
        const delaySec = Math.max(0, durationSec - staticSec);
        const encoded = route.polyline?.encodedPolyline || "";
        return {
          index: idx,
          distanceKm: Number((Number(route.distanceMeters || 0) / 1000).toFixed(1)),
          etaMinutes: Math.max(1, Math.round(durationSec / 60)),
          trafficDelayMinutes: Math.max(0, Math.round(delaySec / 60)),
          congestionLevel: classifyCongestionFromDelay(delaySec),
          coordinates: typeof encoded === "string" && encoded ? decodePolyline(encoded, 5) : [],
          steps:
            route.legs
              ?.flatMap((leg) => leg.steps || [])
              .map((s) => s.navigationInstruction?.instructions)
              .filter(Boolean) || [],
        };
      }),
    };
  } finally {
    clearTimeout(timer);
  }
}

async function routeWithMappls(originLat, originLng, destLat, destLng, apiKey) {
  const url = new URL(`https://apis.mappls.com/advancedmaps/v1/${encodeURIComponent(apiKey)}/route_adv/driving/${originLng},${originLat};${destLng},${destLat}`);
  url.searchParams.set("alternatives", "true");
  url.searchParams.set("geometries", "polyline");
  url.searchParams.set("overview", "full");
  url.searchParams.set("steps", "true");

  const data = await fetchJson(url.toString(), {}, 8000);
  const routes = (data.routes || []).slice(0, 3);
  if (!routes.length) return null;

  return {
    provider: "mappls",
    providerLabel: "Mappls Traffic",
    liveTraffic: true,
    trafficLabel: "Live traffic",
    alternatives: routes.map((route, idx) => ({
      index: idx,
      distanceKm: Number((Number(route.distance || 0) / 1000).toFixed(1)),
      etaMinutes: Math.max(1, Math.round(Number(route.duration || 0) / 60)),
      trafficDelayMinutes: Math.max(0, Math.round(Number(route.duration_traffic_delay || 0) / 60)),
      congestionLevel: route.duration_traffic_delay ? classifyCongestionFromDelay(route.duration_traffic_delay) : "moderate",
      coordinates: typeof route.geometry === "string" ? decodePolyline(route.geometry, 5) : [],
      steps: [],
    })),
  };
}

async function routeWithOpenRouteService(originLat, originLng, destLat, destLng, apiKey) {
  const data = await fetchJson(
    "https://api.openrouteservice.org/v2/directions/driving-car/geojson",
    {
      method: "POST",
      headers: {
        Authorization: apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        coordinates: [[originLng, originLat], [destLng, destLat]],
        alternative_routes: { target_count: 3 },
        instructions: true,
      }),
    },
    8000,
  );
  const features = (data.features || []).slice(0, 3);
  if (!features.length) return null;

  return {
    provider: "openrouteservice",
    providerLabel: "OpenRouteService",
    liveTraffic: false,
    trafficLabel: "No live traffic data",
    alternatives: features.map((feature, idx) => {
      const summary = feature.properties?.summary || {};
      return {
        index: idx,
        distanceKm: Number((Number(summary.distance || 0) / 1000).toFixed(1)),
        etaMinutes: Math.max(1, Math.round(Number(summary.duration || 0) / 60)),
        trafficDelayMinutes: null,
        congestionLevel: "unknown",
        coordinates: (feature.geometry?.coordinates || []).map(([lng, lat]) => [lat, lng]),
        steps: feature.properties?.segments?.flatMap((s) => s.steps || []).map((st) => st.instruction).filter(Boolean) || [],
      };
    }),
  };
}

async function routeWithOsrm(originLat, originLng, destLat, destLng) {
  const coords = `${originLng},${originLat};${destLng},${destLat}`;
  const url = new URL(`https://router.project-osrm.org/route/v1/driving/${coords}`);
  url.searchParams.set("alternatives", "true");
  url.searchParams.set("overview", "full");
  url.searchParams.set("geometries", "geojson");
  url.searchParams.set("steps", "true");

  const data = await fetchJson(url.toString(), {}, 8000);
  const routes = (data.routes || []).slice(0, 3);
  if (!routes.length) return null;

  return {
    provider: "osrm",
    providerLabel: "OSRM Public",
    liveTraffic: false,
    trafficLabel: "No live traffic data",
    alternatives: routes.map((route, idx) => ({
      index: idx,
      distanceKm: Number((Number(route.distance || 0) / 1000).toFixed(1)),
      etaMinutes: Math.max(1, Math.round(Number(route.duration || 0) / 60)),
      trafficDelayMinutes: null,
      congestionLevel: "unknown",
      coordinates: (route.geometry?.coordinates || []).map(([lng, lat]) => [lat, lng]),
      steps: route.legs?.flatMap((leg) => leg.steps || []).map((s) => s.name).filter(Boolean) || [],
    })),
  };
}

export async function computeDrivingRoute({ originLat, originLng, destLat, destLng, env = process.env }) {
  if (
    !Number.isFinite(Number(originLat)) ||
    !Number.isFinite(Number(originLng)) ||
    !Number.isFinite(Number(destLat)) ||
    !Number.isFinite(Number(destLng))
  ) {
    return {
      provider: "unavailable",
      providerLabel: "Unavailable",
      liveTraffic: false,
      trafficLabel: "No live traffic data",
      alternatives: [],
      error: "Origin and destination coordinates are required.",
    };
  }

  const oLat = Number(originLat);
  const oLng = Number(originLng);
  const dLat = Number(destLat);
  const dLng = Number(destLng);

  const cacheKey = `route:${oLat.toFixed(4)},${oLng.toFixed(4)}->${dLat.toFixed(4)},${dLng.toFixed(4)}`;
  const cache = getCacheStore();
  const cached = cache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return { ...cached.value, cacheHit: true };
  }

  const attempts = [];
  const mapboxToken = (env.MAPBOX_ACCESS_TOKEN || "").trim();
  const tomtomKey = (env.TOMTOM_API_KEY || "").trim();
  const mapplsKey = (env.MAPPLS_API_KEY || "").trim();
  const googleMapsKey = (env.GOOGLE_MAPS_API_KEY || env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY || "").trim();
  const orsKey = (env.OPENROUTESERVICE_API_KEY || "").trim();

  if (mapboxToken) attempts.push(() => routeWithMapbox(oLat, oLng, dLat, dLng, mapboxToken));
  if (tomtomKey) attempts.push(() => routeWithTomTom(oLat, oLng, dLat, dLng, tomtomKey));
  if (mapplsKey) attempts.push(() => routeWithMappls(oLat, oLng, dLat, dLng, mapplsKey));
  if (googleMapsKey) attempts.push(() => routeWithGoogleMaps(oLat, oLng, dLat, dLng, googleMapsKey));
  if (orsKey) attempts.push(() => routeWithOpenRouteService(oLat, oLng, dLat, dLng, orsKey));
  attempts.push(() => routeWithOsrm(oLat, oLng, dLat, dLng));

  let quotaExceeded = false;
  for (const runProvider of attempts) {
    try {
      const result = await runProvider();
      if (result && result.alternatives?.length > 0) {
        const value = { ...result, cacheHit: false, ...(quotaExceeded ? { quotaExceeded: true } : {}) };
        cache.set(cacheKey, { value, expiresAt: Date.now() + ROUTE_CACHE_TTL_MS });
        return value;
      }
    } catch (err) {
      if (err?.quotaExceeded) {
        quotaExceeded = true;
        warnThrottled("gmp-routes-quota", 300_000, "Google Maps Routes API quota exceeded; falling back.");
      }
      // Try next provider in fallback order
    }
  }

  return {
    provider: "unavailable",
    providerLabel: "Routing Unavailable",
    liveTraffic: false,
    trafficLabel: "No live traffic data",
    alternatives: [],
    cacheHit: false,
    quotaExceeded,
    error: "All routing providers were unreachable.",
  };
}

export async function computeBestHospitalRoutes({ lat, lng, neededBedType = "ICU", maxCandidates = 5 }) {
  const candidates = (await getSosHospitalCandidates(lat, lng)).slice(0, maxCandidates);
  const hasCoords = Number.isFinite(Number(lat)) && Number.isFinite(Number(lng));
  const providerMeta = getConfiguredRoutingProviders();

  if (!hasCoords) {
    const scoredWithoutRoute = rankHospitalRoutes(
      candidates.map((hospital) => ({
        hospital,
        route: {
          provider: "no-origin-gps",
          providerLabel: "Awaiting patient coordinates",
          liveTraffic: false,
          trafficLabel: "No live traffic data",
          alternatives: [],
        },
      })),
      neededBedType,
    );
    return {
      bestHospital: scoredWithoutRoute[0] || null,
      rankedHospitals: scoredWithoutRoute,
      alternatives: [],
      provider: providerMeta.activeProvider,
      providerLabel: providerMeta.activeLabel,
      liveTraffic: false,
      trafficLabel: "No live traffic data",
      cacheHit: false,
    };
  }

  const routed = await Promise.all(
    candidates.map(async (hospital) => {
      const route = await computeDrivingRoute({
        originLat: Number(lat),
        originLng: Number(lng),
        destLat: Number(hospital.lat),
        destLng: Number(hospital.lng),
      });
      return { hospital, route };
    }),
  );

  const rankedHospitals = rankHospitalRoutes(routed, neededBedType);
  const bestHospital = rankedHospitals[0] || null;
  const bestRoute = bestHospital?.route || null;

  return {
    bestHospital,
    rankedHospitals,
    alternatives: bestRoute?.alternatives || [],
    provider: bestRoute?.provider || providerMeta.activeProvider,
    providerLabel: bestRoute?.providerLabel || providerMeta.activeLabel,
    liveTraffic: Boolean(bestRoute?.liveTraffic),
    trafficLabel: bestRoute?.trafficLabel || "No live traffic data",
    cacheHit: Boolean(bestRoute?.cacheHit),
  };
}

export function clearRoutingCachesForTests() {
  getCacheStore().clear();
  getRateStore().clear();
}
