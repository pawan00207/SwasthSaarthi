import { checkRoutingRateLimit, computeDrivingRoute } from "../../../../lib/sos-routing";

export const dynamic = "force-dynamic";

export async function POST(request) {
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const rate = checkRoutingRateLimit(`maps-proxy:${ip}`);
  if (!rate.allowed) {
    return Response.json(
      { error: "Routing rate limit reached. Try again shortly." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSec || 60) } },
    );
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Valid JSON body is required." }, { status: 400 });
  }

  const originLat = Number(body?.origin?.lat ?? body?.originLat);
  const originLng = Number(body?.origin?.lng ?? body?.originLng);
  const destLat = Number(body?.destination?.lat ?? body?.destLat);
  const destLng = Number(body?.destination?.lng ?? body?.destLng);

  if (
    !Number.isFinite(originLat) ||
    !Number.isFinite(originLng) ||
    !Number.isFinite(destLat) ||
    !Number.isFinite(destLng) ||
    Math.abs(originLat) > 90 ||
    Math.abs(destLat) > 90 ||
    Math.abs(originLng) > 180 ||
    Math.abs(destLng) > 180
  ) {
    return Response.json({ error: "Valid origin and destination coordinates are required." }, { status: 400 });
  }

  const route = await computeDrivingRoute({ originLat, originLng, destLat, destLng });
  const status = route.quotaExceeded && route.alternatives.length === 0 ? 429 : route.alternatives.length ? 200 : 503;

  return Response.json(route, { status, headers: { "Cache-Control": "no-store" } });
}
