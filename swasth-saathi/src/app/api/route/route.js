import hospitals from "../../../features/accessible-routing/hospitals.json";
import { computeDrivingRoute, geocodeLandmark } from "../../../lib/sos-routing";
import { getPrisma } from "../../../lib/prisma";
import { warnThrottled } from "../../../lib/logger";

async function fetchJson(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal, cache: "no-store" });
    if (!response.ok) throw new Error(`Routing provider returned ${response.status}`);
    return response.json();
  } finally {
    clearTimeout(timer);
  }
}

async function geocode(query) {
  const res = await geocodeLandmark(query);
  if (res && Number.isFinite(res.lng) && Number.isFinite(res.lat)) {
    return [res.lng, res.lat];
  }
  throw new Error(`Could not locate "${query}"`);
}

function validCoordinatePair(value) {
  return Array.isArray(value) &&
    value.length === 2 &&
    value.every((coordinate) => Number.isFinite(Number(coordinate))) &&
    Math.abs(Number(value[0])) <= 90 &&
    Math.abs(Number(value[1])) <= 180;
}

export async function POST(request) {
  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  const origin = typeof body.origin === "string" ? body.origin.trim().slice(0, 200) : "";
  const destination = typeof body.destination === "string" ? body.destination.trim().slice(0, 200) : "";
  const mode = body.mode === "ambulance" ? "ambulance" : "accessibility";
  const needs = Array.isArray(body.needs) ? body.needs.filter((item) => typeof item === "string") : [];
  if (!origin || !destination) return Response.json({ error: "Origin and destination are required." }, { status: 400 });
  if ((body.originCoordinates != null && !validCoordinatePair(body.originCoordinates)) ||
      (body.destinationCoordinates != null && !validCoordinatePair(body.destinationCoordinates))) {
    return Response.json({ error: "Coordinates must be valid latitude/longitude pairs." }, { status: 400 });
  }

  let dbHospital = null;
  const prisma = getPrisma();
  if (prisma) {
    try {
      dbHospital = await prisma.hospital.findFirst({
        where: { name: { equals: destination, mode: "insensitive" } },
        select: { name: true, latitude: true, longitude: true },
      });
    } catch {
      dbHospital = null;
    }
  }
  const seedMatch = hospitals.find((item) => item.name.toLowerCase() === destination.toLowerCase());

  try {
    const originCoordinates = validCoordinatePair(body.originCoordinates)
      ? [Number(body.originCoordinates[1]), Number(body.originCoordinates[0])]
      : await geocode(origin);
    const destinationCoordinates = validCoordinatePair(body.destinationCoordinates)
      ? [Number(body.destinationCoordinates[1]), Number(body.destinationCoordinates[0])]
      : dbHospital && Number.isFinite(dbHospital.latitude) && Number.isFinite(dbHospital.longitude)
        ? [dbHospital.longitude, dbHospital.latitude]
        : seedMatch
          ? [seedMatch.lng, seedMatch.lat]
          : await geocode(destination);

    if (mode === "accessibility" && process.env.OPENROUTESERVICE_API_KEY) {
      try {
        const data = await fetchJson("https://api.openrouteservice.org/v2/directions/wheelchair/geojson", {
          method: "POST",
          headers: { Authorization: process.env.OPENROUTESERVICE_API_KEY, "Content-Type": "application/json" },
          body: JSON.stringify({
            coordinates: [originCoordinates, destinationCoordinates],
            instructions: true,
            options: needs.some((item) => item === "Avoid steps" || item === "Avoid stairs")
              ? { avoid_features: ["steps"] }
              : undefined,
          }),
        });
        const feature = data.features?.[0];
        if (feature) {
          const summary = feature.properties?.summary || {};
          const route = {
            distance: Number((summary.distance / 1000).toFixed(1)),
            duration: Math.round(summary.duration / 60),
            trafficDelayMinutes: null,
            coordinates: feature.geometry.coordinates.map(([lng, lat]) => [lat, lng]),
            steps: feature.properties?.segments?.flatMap((segment) => segment.steps || []).map((step) => step.instruction).filter(Boolean),
          };
          return Response.json({
            source: "openrouteservice-wheelchair",
            providerLabel: "OpenRouteService Wheelchair",
            liveTraffic: false,
            trafficLabel: "No live traffic data",
            mock: false,
            mode,
            alternatives: [route],
            ...route,
            warnings: [
              "Wheelchair routing relies on available map data; confirm step-free entrances and temporary closures.",
              "No live traffic data in wheelchair routing mode.",
            ],
          });
        }
      } catch {
        // Fall through to traffic-aware driving cascade
      }
    }

    const driving = await computeDrivingRoute({
      originLat: originCoordinates[1],
      originLng: originCoordinates[0],
      destLat: destinationCoordinates[1],
      destLng: destinationCoordinates[0],
    });

    if (driving.alternatives?.length > 0) {
      const alternatives = driving.alternatives.map((alt) => ({
        distance: alt.distanceKm,
        duration: alt.etaMinutes,
        trafficDelayMinutes: alt.trafficDelayMinutes,
        congestionLevel: alt.congestionLevel,
        coordinates: alt.coordinates,
        steps: alt.steps || [],
      }));
      return Response.json({
        source: driving.provider,
        providerLabel: driving.providerLabel,
        liveTraffic: driving.liveTraffic,
        trafficLabel: driving.trafficLabel,
        mock: false,
        mode,
        alternatives,
        ...alternatives[0],
        warnings: [
          ...(driving.liveTraffic
            ? ["Live traffic-aware ETA is an estimate; verify emergency lane conditions."]
            : ["No live traffic data from active routing provider; verify road conditions directly."]),
          ...(mode === "accessibility" ? ["Driving corridor shown as preview; confirm step-free hospital entrance."] : []),
        ],
      });
    }
  } catch (error) {
    warnThrottled("route:live-calc", 120_000, "Could not calculate live hospital route", error?.name || "routing error");
  }

  return Response.json(
    {
      error: "Live routing providers are currently unavailable. Call 108/112 or use Google Maps directions directly.",
      source: "unavailable",
      liveTraffic: false,
      trafficLabel: "No live traffic data",
    },
    { status: 503 },
  );
}
