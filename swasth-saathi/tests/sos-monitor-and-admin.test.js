import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearMemorySosStoreForTests,
  createTrackingTokenPair,
  saveMemoryResponderLocation,
  saveMemorySosEvent,
} from "../src/lib/sos-live-store.js";
import { GET as monitorGet } from "../src/app/api/sos/monitor/route.js";
import { GET as webhookHealthGet } from "../src/app/api/telegram/webhook-health/route.js";
import { POST as simulateResponderPost } from "../src/app/api/admin/simulate-responder/route.js";

describe("SOS Monitor API & Admin Setup Tools", () => {
  const originalFetch = globalThis.fetch;
  const originalEnv = {
    MAPBOX_ACCESS_TOKEN: process.env.MAPBOX_ACCESS_TOKEN,
    TOMTOM_API_KEY: process.env.TOMTOM_API_KEY,
    TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN,
    TELEGRAM_CHAT_ID: process.env.TELEGRAM_CHAT_ID,
    TELEGRAM_WEBHOOK_SECRET: process.env.TELEGRAM_WEBHOOK_SECRET,
  };

  beforeEach(() => {
    clearMemorySosStoreForTests();
    delete process.env.MAPBOX_ACCESS_TOKEN;
    delete process.env.TOMTOM_API_KEY;
    delete process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.TELEGRAM_CHAT_ID;
    delete process.env.TELEGRAM_WEBHOOK_SECRET;
  });

  afterEach(() => {
    clearMemorySosStoreForTests();
    globalThis.fetch = originalFetch;
    for (const [k, v] of Object.entries(originalEnv)) {
      if (v !== undefined) process.env[k] = v;
      else delete process.env[k];
    }
  });

  it("returns active routing provider, live traffic boolean, and patient/responder timestamps from /api/sos/monitor", async () => {
    process.env.MAPBOX_ACCESS_TOKEN = "pk.test-mapbox-token";
    const { token, tokenHash } = createTrackingTokenPair();
    const patientIso = "2026-11-26T09:00:00.000Z";
    const responderIso = "2026-11-26T09:02:00.000Z";

    saveMemorySosEvent(
      {
        id: "SOS-LIVE-MON-1",
        status: "dispatching",
        isDrill: true,
        neededBedType: "ICU",
        latitude: 28.6129,
        longitude: 77.2295,
        locationAccuracy: 10,
        locationUpdatedAt: patientIso,
        hospitalName: "AIIMS New Delhi",
        routeSummary: {
          bestHospitalName: "AIIMS New Delhi",
          etaMinutes: 9,
          distanceKm: 6.4,
          provider: "mapbox",
          providerLabel: "Mapbox Driving-Traffic",
          liveTraffic: true,
          trafficLabel: "Live traffic enabled",
        },
      },
      { trackingTokenHash: tokenHash },
    );

    saveMemoryResponderLocation("SOS-LIVE-MON-1", {
      latitude: 28.6195,
      longitude: 77.219,
      responderLabel: "Ambulance-04",
      isLive: true,
      updatedAt: responderIso,
    });

    const res = await monitorGet(new Request(`http://localhost/api/sos/monitor?token=${encodeURIComponent(token)}`));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.polledTables).toEqual(["sos_events", "sos_responder_locations"]);
    expect(json.routing.activeProvider).toBe("mapbox");
    expect(json.routing.activeProviderLabel).toContain("Mapbox");
    expect(json.routing.liveTrafficEnabled).toBe(true);
    expect(json.activeEvent.patientLocationUpdatedAt).toBe(patientIso);
    expect(json.activeEvent.responderLocationUpdatedAt).toBe(responderIso);
    expect(json.activeEvent.responderCoordinates.distanceKm).toBeGreaterThan(0);
    expect(JSON.stringify(json)).not.toContain("pk.test-mapbox-token");
  });

  it("calls Telegram getWebhookInfo via /api/telegram/webhook-health without leaking bot token", async () => {
    process.env.TELEGRAM_BOT_TOKEN = "12345:secret-bot-token";
    process.env.TELEGRAM_CHAT_ID = "987654321";
    process.env.TELEGRAM_WEBHOOK_SECRET = "super-secret-header";

    globalThis.fetch = vi.fn(async (url) => {
      expect(String(url)).toContain("/getWebhookInfo");
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          result: {
            url: "https://swasth.example.com/api/telegram/webhook",
            pending_update_count: 0,
            allowed_updates: ["message", "edited_message", "callback_query"],
          },
        }),
      };
    });

    const res = await webhookHealthGet();
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.ok).toBe(true);
    expect(json.urlSet).toBe(true);
    expect(json.urlHost).toBe("swasth.example.com");
    expect(json.hasRequiredUpdates).toBe(true);
    expect(json.secretTokenConfigured).toBe(true);
    expect(JSON.stringify(json)).not.toContain("secret-bot-token");
    expect(JSON.stringify(json)).not.toContain("super-secret-header");
  });

  it("simulates a responder live location update via /api/admin/simulate-responder and updates monitor coordinates", async () => {
    const { token, tokenHash } = createTrackingTokenPair();
    saveMemorySosEvent(
      {
        id: "SOS-LIVE-ADMIN-SIM",
        status: "sent",
        isDrill: true,
        latitude: 28.6129,
        longitude: 77.2295,
        locationUpdatedAt: new Date().toISOString(),
      },
      { trackingTokenHash: tokenHash, telegramChatId: "-100111" },
    );

    const simRes = await simulateResponderPost(
      new Request("http://localhost/api/admin/simulate-responder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eventId: "SOS-LIVE-ADMIN-SIM",
          responderLabel: "Unit-09",
          latitude: 28.625,
          longitude: 77.21,
        }),
      }),
    );
    const simJson = await simRes.json();

    expect(simRes.status).toBe(200);
    expect(simJson.ok).toBe(true);
    expect(simJson.responderLocation.lat).toBe(28.625);
    expect(simJson.responderLocation.lng).toBe(77.21);

    const monRes = await monitorGet(new Request(`http://localhost/api/sos/monitor?token=${encodeURIComponent(token)}`));
    const monJson = await monRes.json();
    expect(monJson.activeEvent.responderCoordinates.lat).toBe(28.625);
    expect(monJson.activeEvent.responderLocationUpdatedAt).toBeTruthy();
  });
});
