export const FRESH_BED_MAX_AGE_MS = 6 * 60 * 60 * 1000;
export const RECOMMENDED_ROUTE_LABEL = "Fastest low-traffic route to best-suited hospital";

export function haversineDistanceKm(lat1, lon1, lat2, lon2) {
  const rad = (v) => (v * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function isBedFresh(updatedAt, nowMs = Date.now()) {
  if (!updatedAt) return false;
  const ts = new Date(updatedAt).getTime();
  if (!Number.isFinite(ts) || ts <= 0) return false;
  return nowMs - ts >= -60_000 && nowMs - ts <= FRESH_BED_MAX_AGE_MS;
}

export function formatFreshnessLabel(updatedAt, nowMs = Date.now()) {
  if (!updatedAt) return "Unverified availability";
  const ts = new Date(updatedAt).getTime();
  if (!Number.isFinite(ts) || ts <= 0) return "Unverified availability";
  const diffMin = Math.max(0, Math.round((nowMs - ts) / 60_000));
  if (diffMin < 1) return "Updated just now";
  if (diffMin < 60) return `Updated ${diffMin} min ago`;
  const diffHours = Math.round(diffMin / 60);
  if (diffHours <= 6) return `Updated ${diffHours}h ago`;
  return `Stale (${diffHours}h ago)`;
}

export function getConfiguredRoutingProviders(env = process.env) {
  const googleMapsKey = String(
    env.GOOGLE_MAPS_API_KEY || env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY || "",
  ).trim();
  const providers = [
    {
      id: "mapbox",
      label: "Mapbox Driving-Traffic",
      configured: Boolean(String(env.MAPBOX_ACCESS_TOKEN || "").trim()),
      liveTraffic: true,
    },
    {
      id: "tomtom",
      label: "TomTom Traffic Routing",
      configured: Boolean(String(env.TOMTOM_API_KEY || "").trim()),
      liveTraffic: true,
    },
    {
      id: "mappls",
      label: "Mappls Traffic Routing",
      configured: Boolean(String(env.MAPPLS_API_KEY || "").trim()),
      liveTraffic: true,
    },
    {
      id: "google_maps",
      label: "Google Maps Routes API (Traffic)",
      configured: Boolean(googleMapsKey),
      liveTraffic: true,
    },
    {
      id: "openrouteservice",
      label: "OpenRouteService",
      configured: Boolean(String(env.OPENROUTESERVICE_API_KEY || "").trim()),
      liveTraffic: false,
    },
    {
      id: "osrm",
      label: "OSRM Public (No live traffic data)",
      configured: true,
      liveTraffic: false,
    },
  ];
  const active = providers.find((p) => p.configured) || providers[providers.length - 1];
  return {
    providers,
    activeProvider: active.id,
    activeLabel: active.label,
    liveTrafficSupported: active.liveTraffic,
  };
}

const CONGESTION_PENALTY = {
  low: 0,
  moderate: 6,
  heavy: 16,
  severe: 28,
  unknown: 4,
};

export function scoreHospitalCandidate(candidate, routeResult, neededBedType = "ICU", nowMs = Date.now()) {
  const bedKey = String(neededBedType || "ICU").toLowerCase();
  const bedCountRaw = candidate?.[bedKey];
  const hasBedData = bedCountRaw !== null && bedCountRaw !== undefined && Number.isFinite(Number(bedCountRaw));
  const bedCount = hasBedData ? Number(bedCountRaw) : null;
  const fresh = isBedFresh(candidate?.staffUpdatedAt || candidate?.lastUpdated, nowMs);
  const emergencyYes =
    candidate?.emergency === true ||
    String(candidate?.emergency || "").toLowerCase() === "yes";

  const primaryRoute = routeResult?.alternatives?.[0] || null;
  const etaMinutes = primaryRoute && Number.isFinite(primaryRoute.etaMinutes)
    ? Number(primaryRoute.etaMinutes)
    : null;
  const distanceKm = primaryRoute && Number.isFinite(primaryRoute.distanceKm)
    ? Number(primaryRoute.distanceKm)
    : Number.isFinite(Number(candidate?.straightDistanceKm))
      ? Number(candidate.straightDistanceKm)
      : null;
  const congestionLevel = primaryRoute?.congestionLevel || "unknown";
  const trafficDelayMinutes = Number.isFinite(Number(primaryRoute?.trafficDelayMinutes))
    ? Number(primaryRoute.trafficDelayMinutes)
    : 0;
  const alternativesCount = Array.isArray(routeResult?.alternatives) ? routeResult.alternatives.length : 0;

  // Lower penalty = better rank; transform into higher-is-better score (0..100+ scale)
  // ETA carries the highest weight (2.2 points per minute penalty)
  const effectiveEta = etaMinutes != null ? etaMinutes : (distanceKm != null ? distanceKm * 3.5 : 45);
  const etaPenalty = effectiveEta * 2.2;
  const bedBonus =
    hasBedData && bedCount > 0
      ? (fresh ? 24 : 10) + Math.min(8, bedCount)
      : hasBedData && bedCount === 0
        ? -20
        : -6;
  const emergencyBonus = emergencyYes ? 12 : 0;
  const congestionPenalty = CONGESTION_PENALTY[congestionLevel] ?? CONGESTION_PENALTY.unknown;
  const alternativesBonus = Math.min(6, Math.max(0, alternativesCount - 1) * 3);

  const score = Number((100 - etaPenalty - congestionPenalty + bedBonus + emergencyBonus + alternativesBonus).toFixed(2));

  const freshnessText = hasBedData
    ? formatFreshnessLabel(candidate?.staffUpdatedAt || candidate?.lastUpdated, nowMs)
    : "Bed data not reported (OSM facility)";

  const bedSummary = hasBedData
    ? `${bedCount} ${neededBedType} bed${bedCount === 1 ? "" : "s"} (${freshnessText})`
    : `${neededBedType} bed status unverified`;

  const trafficText = routeResult?.liveTraffic
    ? `Traffic: ${congestionLevel}${trafficDelayMinutes > 0 ? ` (+${trafficDelayMinutes} min delay)` : ""}`
    : "No live traffic data";

  const whyThisHospital = [
    etaMinutes != null
      ? `ETA ${etaMinutes} min (${distanceKm ?? "?"} km)`
      : `Straight-line ${distanceKm ?? "?"} km (routing unavailable)`,
    bedSummary,
    emergencyYes ? "24/7 Emergency department" : "General hospital / clinic",
    trafficText,
    alternativesCount > 1 ? `${alternativesCount} route options` : "Single primary corridor",
  ];

  return {
    score,
    label: RECOMMENDED_ROUTE_LABEL,
    etaMinutes,
    distanceKm,
    congestionLevel,
    trafficDelayMinutes,
    alternativesCount,
    bedCount,
    bedFresh: fresh,
    freshnessLabel: freshnessText,
    emergencyYes,
    whyThisHospital,
  };
}

export function rankHospitalRoutes(items, neededBedType = "ICU", nowMs = Date.now()) {
  return [...items]
    .map((item) => {
      const scored = scoreHospitalCandidate(item.hospital, item.route, neededBedType, nowMs);
      return {
        ...item.hospital,
        route: item.route,
        ...scored,
      };
    })
    .sort((a, b) => b.score - a.score);
}
