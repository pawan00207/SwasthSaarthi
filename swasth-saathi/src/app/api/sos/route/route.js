import { getPrisma } from "../../../../lib/prisma";
import { checkRoutingRateLimit, computeBestHospitalRoutes, computeDrivingRoute } from "../../../../lib/sos-routing";
import { getMemorySosEventById, saveMemorySosEvent } from "../../../../lib/sos-live-store";

export const dynamic = "force-dynamic";

async function handleRouteCompute({ lat, lng, destLat, destLng, neededBedType = "ICU", eventId = null, request }) {
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  const rate = checkRoutingRateLimit(`sos-route:${ip}`);
  if (!rate.allowed) {
    return Response.json(
      { error: `Routing rate limit exceeded. Retry in ${rate.retryAfterSec}s.` },
      { status: 429 },
    );
  }

  // Point-to-point route query (e.g. responder -> patient or responder -> hospital)
  if (Number.isFinite(destLat) && Number.isFinite(destLng) && Number.isFinite(lat) && Number.isFinite(lng)) {
    const route = await computeDrivingRoute({
      originLat: lat,
      originLng: lng,
      destLat,
      destLng,
    });
    return Response.json(route, { headers: { "Cache-Control": "no-store" } });
  }

  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return Response.json({ error: "Valid latitude and longitude are required." }, { status: 400 });
  }

  const result = await computeBestHospitalRoutes({
    lat,
    lng,
    neededBedType: ["ICU", "Oxygen", "Ventilator", "Pediatric", "General"].includes(neededBedType)
      ? neededBedType
      : "ICU",
    maxCandidates: 5,
  });

  if (eventId && result.bestHospital) {
    const summary = {
      bestHospitalId: result.bestHospital.id,
      bestHospitalName: result.bestHospital.name,
      bestHospitalLat: result.bestHospital.lat,
      bestHospitalLng: result.bestHospital.lng,
      etaMinutes: result.bestHospital.etaMinutes ?? null,
      distanceKm: result.bestHospital.distanceKm ?? null,
      bedCount: result.bestHospital.bedCount ?? null,
      bedFresh: Boolean(result.bestHospital.bedFresh),
      freshnessLabel: result.bestHospital.freshnessLabel || null,
      congestionLevel: result.bestHospital.congestionLevel || "unknown",
      trafficDelayMinutes: result.bestHospital.trafficDelayMinutes ?? null,
      label: result.bestHospital.label,
      whyThisHospital: result.bestHospital.whyThisHospital || [],
      provider: result.provider,
      providerLabel: result.providerLabel,
      liveTraffic: Boolean(result.liveTraffic),
      trafficLabel: result.trafficLabel || "No live traffic data",
      isSeedFallback: Boolean(result.bestHospital.isSeedFallback),
      alternatives: (result.alternatives || []).slice(0, 3).map((alt) => ({
        index: alt.index,
        distanceKm: alt.distanceKm,
        etaMinutes: alt.etaMinutes,
        trafficDelayMinutes: alt.trafficDelayMinutes,
        congestionLevel: alt.congestionLevel,
        coordinates: alt.coordinates,
      })),
      updatedAt: new Date().toISOString(),
    };

    const mem = getMemorySosEventById(eventId);
    if (mem) {
      saveMemorySosEvent({
        ...mem,
        latitude: lat,
        longitude: lng,
        hospitalName: result.bestHospital.name,
        routeSummary: summary,
      });
    }

    const prisma = getPrisma();
    if (prisma && !String(eventId).startsWith("SOS-LIVE-")) {
      await prisma.sosEvent.update({
        where: { id: eventId },
        data: { routeSummary: summary },
      }).catch(() => {});
    }
  }

  return Response.json(result, { headers: { "Cache-Control": "no-store" } });
}

export async function GET(request) {
  const url = new URL(request.url);
  const lat = Number(url.searchParams.get("lat"));
  const lng = Number(url.searchParams.get("lng"));
  const destLat = url.searchParams.has("destLat") ? Number(url.searchParams.get("destLat")) : Number.NaN;
  const destLng = url.searchParams.has("destLng") ? Number(url.searchParams.get("destLng")) : Number.NaN;
  const neededBedType = url.searchParams.get("neededBedType") || "ICU";
  const eventId = url.searchParams.get("eventId") || null;
  return handleRouteCompute({ lat, lng, destLat, destLng, neededBedType, eventId, request });
}

export async function POST(request) {
  const body = await request.json().catch(() => ({}));
  const lat = Number(body.lat ?? body.latitude);
  const lng = Number(body.lng ?? body.longitude);
  const destLat = body.destLat != null ? Number(body.destLat) : Number.NaN;
  const destLng = body.destLng != null ? Number(body.destLng) : Number.NaN;
  const neededBedType = body.neededBedType || "ICU";
  const eventId = body.eventId || null;
  return handleRouteCompute({ lat, lng, destLat, destLng, neededBedType, eventId, request });
}
