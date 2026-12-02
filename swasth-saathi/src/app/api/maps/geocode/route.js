import { checkRoutingRateLimit, geocodeLandmark } from "../../../../lib/sos-routing";

export const dynamic = "force-dynamic";

export async function GET(request) {
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const rate = checkRoutingRateLimit(`geocode:${ip}`);
  if (!rate.allowed) {
    return Response.json({ error: "Geocoding rate limit reached." }, { status: 429 });
  }

  const query = new URL(request.url).searchParams.get("q") || "";
  if (!query.trim()) {
    return Response.json({ error: "Search query 'q' is required." }, { status: 400 });
  }

  const result = await geocodeLandmark(query);
  if (!result) {
    return Response.json({ error: "Location not found." }, { status: 404 });
  }

  return Response.json(result, { headers: { "Cache-Control": "no-store" } });
}
