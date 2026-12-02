import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  RECOMMENDED_ROUTE_LABEL,
  getConfiguredRoutingProviders,
  isBedFresh,
  rankHospitalRoutes,
  scoreHospitalCandidate,
} from "../src/lib/sos-scoring";
import {
  clearRoutingCachesForTests,
  computeDrivingRoute,
} from "../src/lib/sos-routing";

describe("SOS hospital scoring & routing provider cascade", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    clearRoutingCachesForTests();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("ranks faster low-traffic hospital with fresh <6h beds above slower stale hospital", () => {
    const nowMs = new Date("2026-11-26T10:00:00Z").getTime();
    const freshTimestamp = new Date(nowMs - 45 * 60 * 1000).toISOString();
    const staleTimestamp = new Date(nowMs - 10 * 60 * 60 * 1000).toISOString();

    expect(isBedFresh(freshTimestamp, nowMs)).toBe(true);
    expect(isBedFresh(staleTimestamp, nowMs)).toBe(false);

    const ranked = rankHospitalRoutes(
      [
        {
          hospital: {
            id: "h-slow-stale",
            name: "Far Stale Clinic",
            icu: 2,
            emergency: false,
            staffUpdatedAt: staleTimestamp,
          },
          route: {
            liveTraffic: true,
            alternatives: [
              { etaMinutes: 26, distanceKm: 12.1, congestionLevel: "heavy", trafficDelayMinutes: 8 },
            ],
          },
        },
        {
          hospital: {
            id: "h-fast-fresh",
            name: "AIIMS Trauma Center",
            icu: 5,
            emergency: true,
            staffUpdatedAt: freshTimestamp,
          },
          route: {
            liveTraffic: true,
            alternatives: [
              { etaMinutes: 9, distanceKm: 4.2, congestionLevel: "low", trafficDelayMinutes: 0 },
              { etaMinutes: 12, distanceKm: 5.0, congestionLevel: "moderate", trafficDelayMinutes: 2 },
            ],
          },
        },
      ],
      "ICU",
      nowMs,
    );

    expect(ranked[0].id).toBe("h-fast-fresh");
    expect(ranked[0].label).toBe(RECOMMENDED_ROUTE_LABEL);
    expect(ranked[0].label.toLowerCase()).not.toContain("safest");
    expect(ranked[0].bedFresh).toBe(true);
    expect(ranked[0].whyThisHospital.join(" ")).toContain("5 ICU beds");
    expect(ranked[0].whyThisHospital.join(" ")).toContain("24/7 Emergency");
  });

  it("truthfully labels non-traffic fallback with 'No live traffic data'", () => {
    const scored = scoreHospitalCandidate(
      { id: "h-osm", name: "OSM Hospital", emergency: true },
      {
        liveTraffic: false,
        alternatives: [{ etaMinutes: 14, distanceKm: 6.1, congestionLevel: "unknown", trafficDelayMinutes: null }],
      },
      "ICU",
    );

    expect(scored.whyThisHospital).toContain("No live traffic data");
  });

  it("reports provider priority order Mapbox -> TomTom -> Mappls -> ORS -> OSRM", () => {
    expect(getConfiguredRoutingProviders({}).activeProvider).toBe("osrm");
    expect(getConfiguredRoutingProviders({ OPENROUTESERVICE_API_KEY: "ors" }).activeProvider).toBe("openrouteservice");
    expect(getConfiguredRoutingProviders({ MAPPLS_API_KEY: "mp", OPENROUTESERVICE_API_KEY: "ors" }).activeProvider).toBe("mappls");
    expect(getConfiguredRoutingProviders({ TOMTOM_API_KEY: "tt", MAPPLS_API_KEY: "mp" }).activeProvider).toBe("tomtom");
    expect(getConfiguredRoutingProviders({ MAPBOX_ACCESS_TOKEN: "mb", TOMTOM_API_KEY: "tt" }).activeProvider).toBe("mapbox");
  });

  it("falls back from failing Mapbox -> TomTom -> OSRM and caches result for 25s", async () => {
    const fetchMock = vi.fn(async (url) => {
      const target = String(url);
      if (target.includes("api.mapbox.com")) {
        return { ok: false, status: 503, json: async () => ({}) };
      }
      if (target.includes("api.tomtom.com")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            routes: [
              {
                summary: {
                  lengthInMeters: 5200,
                  travelTimeInSeconds: 720,
                  trafficDelayInSeconds: 120,
                },
                legs: [
                  {
                    points: [
                      { latitude: 28.6129, longitude: 77.2295 },
                      { latitude: 28.5672, longitude: 77.21 },
                    ],
                  },
                ],
              },
            ],
          }),
        };
      }
      return { ok: false, status: 500, json: async () => ({}) };
    });
    globalThis.fetch = fetchMock;

    const first = await computeDrivingRoute({
      originLat: 28.6129,
      originLng: 77.2295,
      destLat: 28.5672,
      destLng: 77.21,
      env: { MAPBOX_ACCESS_TOKEN: "mb-test", TOMTOM_API_KEY: "tt-test" },
    });

    expect(first.provider).toBe("tomtom");
    expect(first.liveTraffic).toBe(true);
    expect(first.alternatives[0].etaMinutes).toBe(12);
    expect(first.alternatives[0].trafficDelayMinutes).toBe(2);
    expect(first.cacheHit).toBe(false);

    // Second call hits 25s cache without calling fetch again
    const second = await computeDrivingRoute({
      originLat: 28.6129,
      originLng: 77.2295,
      destLat: 28.5672,
      destLng: 77.21,
      env: { MAPBOX_ACCESS_TOKEN: "mb-test", TOMTOM_API_KEY: "tt-test" },
    });
    expect(second.cacheHit).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("falls back to OSRM public with liveTraffic=false when all keyed providers fail or are absent", async () => {
    globalThis.fetch = vi.fn(async (url) => {
      if (String(url).includes("router.project-osrm.org")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            routes: [
              {
                distance: 4800,
                duration: 600,
                geometry: {
                  coordinates: [
                    [77.2295, 28.6129],
                    [77.21, 28.5672],
                  ],
                },
                legs: [{ steps: [{ name: "Ring Road" }] }],
              },
            ],
          }),
        };
      }
      return { ok: false, status: 500, json: async () => ({}) };
    });

    const route = await computeDrivingRoute({
      originLat: 28.6129,
      originLng: 77.2295,
      destLat: 28.5672,
      destLng: 77.21,
      env: {},
    });

    expect(route.provider).toBe("osrm");
    expect(route.liveTraffic).toBe(false);
    expect(route.trafficLabel).toBe("No live traffic data");
    expect(route.alternatives[0].distanceKm).toBe(4.8);
    expect(route.alternatives[0].etaMinutes).toBe(10);
  });

  it("includes Google Maps Routes API (Traffic) in provider priority and decodes traffic-aware route", async () => {
    expect(
      getConfiguredRoutingProviders({
        GOOGLE_MAPS_API_KEY: "gm-key",
        OPENROUTESERVICE_API_KEY: "ors-key",
      }).activeProvider,
    ).toBe("google_maps");

    globalThis.fetch = vi.fn(async (url, opts) => {
      expect(String(url)).toContain("routes.googleapis.com/directions/v2:computeRoutes");
      expect(opts.headers["X-Goog-Maps-Solution-ID"]).toBe("gmp_mcp_codeassist_v1_aistudio");
      return {
        ok: true,
        status: 200,
        json: async () => ({
          routes: [
            {
              distanceMeters: 6400,
              duration: "780s",
              staticDuration: "600s",
              polyline: { encodedPolyline: "_p~iF~ps|U_ulLnnqC" },
              legs: [{ steps: [{ navigationInstruction: { instructions: "Head south on Ring Rd" } }] }],
            },
          ],
        }),
      };
    });

    const route = await computeDrivingRoute({
      originLat: 28.6129,
      originLng: 77.2295,
      destLat: 28.5672,
      destLng: 77.21,
      env: { GOOGLE_MAPS_API_KEY: "gm-test" },
    });

    expect(route.provider).toBe("google_maps");
    expect(route.liveTraffic).toBe(true);
    expect(route.alternatives[0].etaMinutes).toBe(13);
    expect(route.alternatives[0].trafficDelayMinutes).toBe(3);
    expect(route.alternatives[0].coordinates.length).toBe(2);
    expect(route.alternatives[0].steps[0]).toBe("Head south on Ring Rd");
  });

  it("falls back to OSRM cleanly with quotaExceeded=true when Google Maps Routes returns HTTP 429", async () => {
    globalThis.fetch = vi.fn(async (url) => {
      if (String(url).includes("routes.googleapis.com")) {
        return {
          ok: false,
          status: 429,
          json: async () => ({ error: { status: "RESOURCE_EXHAUSTED" } }),
        };
      }
      if (String(url).includes("router.project-osrm.org")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            routes: [
              {
                distance: 5000,
                duration: 600,
                geometry: {
                  coordinates: [
                    [77.2295, 28.6129],
                    [77.21, 28.5672],
                  ],
                },
                legs: [{ steps: [] }],
              },
            ],
          }),
        };
      }
      return { ok: false, status: 500, json: async () => ({}) };
    });

    const route = await computeDrivingRoute({
      originLat: 28.6129,
      originLng: 77.2295,
      destLat: 28.5672,
      destLng: 77.21,
      env: { GOOGLE_MAPS_API_KEY: "gm-test" },
    });

    expect(route.provider).toBe("osrm");
    expect(route.quotaExceeded).toBe(true);
    expect(route.liveTraffic).toBe(false);
  });
});

