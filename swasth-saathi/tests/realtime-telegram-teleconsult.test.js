import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildDashboardBedSummary,
  classifyBedAvailabilityStatus,
  fetchExternalHospitalBedFeed,
  normalizeExternalBedRecord,
} from "../src/lib/hospital-bed-service";
import { emitTopicEvent, getSseTopicSubscriberCount, subscribeTopic } from "../src/lib/sse-hub";
import { buildSosInlineKeyboard, formatSosAlertTelegramMessage } from "../src/lib/telegram";
import {
  clearMemorySosStoreForTests,
  createTrackingTokenPair,
  saveMemorySosEvent,
} from "../src/lib/sos-live-store";
import { GET as liveHospitalsGet, POST as liveHospitalsPost } from "../src/app/api/hospitals/live/route";
import { GET as trackGet, POST as trackPost } from "../src/app/api/sos/track/[token]/route";

describe("SSE Hub, Live Hospital API, Telegram Website Links & Teleconsult Videos", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    clearMemorySosStoreForTests();
  });

  afterEach(() => {
    clearMemorySosStoreForTests();
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it("delivers topic-scoped real-time events via sse-hub and cleans up listeners", () => {
    const received = [];
    const unsub = subscribeTopic("bed-inventory-live", (msg) => received.push(msg));
    expect(getSseTopicSubscriberCount("bed-inventory-live")).toBeGreaterThanOrEqual(1);

    emitTopicEvent("bed-inventory-live", "telemetry_updated", { hospitalId: "hosp-1", icu: 14 });
    emitTopicEvent("unrelated-topic", "ping", { ok: true });

    expect(received).toHaveLength(1);
    expect(received[0].topic).toBe("bed-inventory-live");
    expect(received[0].payload.icu).toBe(14);

    unsub();
  });

  it("fetches and normalizes live hospital beds via HOSPITAL_BED_API_URL and key in hospital-bed-service", async () => {
    process.env.HOSPITAL_BED_API_URL = "https://hms-gateway.example.in/api/beds";
    process.env.HOSPITAL_BED_API_KEY = "test-bed-service-key-123";

    const fetchMock = vi.fn(async (url, init) => ({
      ok: true,
      status: 200,
      json: async () => ({
        records: [
          {
            hospital_id: "aiims-ext-1",
            hospital_name: "AIIMS Trauma Centre",
            district: "New Delhi",
            icu_available: 12,
            oxygen_available: 30,
            ventilator_available: 6,
            pediatric_available: 2,
          },
          {
            hospital_id: "full-hosp-2",
            hospital_name: "Metro Overflow Ward",
            city: "Mumbai",
            icu: 0,
            oxygen: 0,
            ventilator: 0,
            pediatric: 0,
            general: 0,
          },
        ],
      }),
      __url: url,
      __init: init,
    }));
    globalThis.fetch = fetchMock;

    const feed = await fetchExternalHospitalBedFeed();
    expect(feed.ok).toBe(true);
    expect(feed.configured).toBe(true);
    expect(feed.upstreamStatus).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, reqInit] = fetchMock.mock.calls[0];
    expect(reqInit.headers["x-api-key"]).toBe("test-bed-service-key-123");
    expect(reqInit.headers.Authorization).toBe("Bearer test-bed-service-key-123");

    expect(feed.hospitals).toHaveLength(2);
    expect(feed.hospitals[0].availabilityStatus).toBe("available");
    expect(feed.hospitals[1].availabilityStatus).toBe("full");

    const summary = buildDashboardBedSummary(feed.hospitals);
    expect(summary.hospitalCount).toBe(2);
    expect(summary.availableHospitals).toBe(1);
    expect(summary.fullHospitals).toBe(1);
    expect(summary.icu).toBe(12);
    expect(summary.oxygen).toBe(30);

    expect(classifyBedAvailabilityStatus({ icu: 2, oxygen: 4 }).status).toBe("limited");
    expect(normalizeExternalBedRecord({})).toBeNull();
  });

  it("serves live hospital telemetry via GET /api/hospitals/live and updates beds with HOSPITAL_BED_API_KEY via POST", async () => {
    process.env.HOSPITAL_BED_API_KEY = "unit-hospital-telemetry-secret";

    const unauth = await liveHospitalsPost(
      new Request("http://localhost/api/hospitals/live", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-api-key": "wrong-key" },
        body: JSON.stringify({ hospitalId: "aiims-delhi", icu: 19 }),
      }),
    );
    expect(unauth.status).toBe(401);

    const beforeRes = await liveHospitalsGet(new Request("http://localhost/api/hospitals/live"));
    const beforeJson = await beforeRes.json();
    expect(beforeRes.status).toBe(200);
    expect(beforeJson.apiEndpoint).toBe("/api/hospitals/live");
    expect(Array.isArray(beforeJson.hospitals)).toBe(true);
    expect(beforeJson.hospitals.length).toBeGreaterThan(0);
    expect(Number(beforeJson.hospitals[0].distance)).toBeLessThan(100);
    expect(beforeJson.summary.availableHospitals).toBeGreaterThan(0);

    const targetHospital = beforeJson.hospitals[0];
    const nextIcu = Number(targetHospital.icu || 0) + 7;

    const updateRes = await liveHospitalsPost(
      new Request("http://localhost/api/hospitals/live", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": "unit-hospital-telemetry-secret",
        },
        body: JSON.stringify({
          hospitalId: targetHospital.id,
          icuAvailable: nextIcu,
          erWaitMinutes: 8,
        }),
      }),
    );
    const updateJson = await updateRes.json();
    expect(updateRes.status).toBe(200);
    expect(updateJson.ok).toBe(true);
    expect(updateJson.hospital.icu).toBe(nextIcu);

    const afterRes = await liveHospitalsGet(new Request("http://localhost/api/hospitals/live"));
    const afterJson = await afterRes.json();
    const updatedTarget = afterJson.hospitals.find((h) => h.id === targetHospital.id);
    expect(updatedTarget?.icu).toBe(nextIcu);
    expect(updatedTarget?.erWaitMinutes).toBe(8);
  });

  it("adds clickable website live-location URL buttons and live map link in Telegram notifications", () => {
    const publicMarkup = buildSosInlineKeyboard("SOS-LIVE-99", {
      trackingUrl: "https://swasth.example.com/track/tok123",
    });
    expect(publicMarkup.inline_keyboard[0]).toHaveLength(2);
    expect(publicMarkup.inline_keyboard[0][0].url).toBe("https://swasth.example.com/track/tok123");
    expect(publicMarkup.inline_keyboard[0][1].url).toBe("https://swasth.example.com/track/tok123?role=responder&share=1");

    const msgText = formatSosAlertTelegramMessage({
      sosEvent: {
        id: "SOS-LIVE-99",
        status: "sent",
        neededBedType: "ICU",
        latitude: 28.6129,
        longitude: 77.2295,
        createdAt: "2026-12-01T12:00:00.000Z",
      },
      locationShared: true,
      trackingUrl: "https://swasth.example.com/track/tok123",
    });
    expect(msgText).toContain("Live Updating Map (Website): https://swasth.example.com/track/tok123");

    const localMarkup = buildSosInlineKeyboard("SOS-LIVE-99", {
      trackingUrl: "http://localhost:3000/track/tok123",
    });
    expect(localMarkup.inline_keyboard).toHaveLength(2);
    expect(localMarkup.inline_keyboard[0][0].callback_data).toBe("sos:ack:SOS-LIVE-99");
  });

  it("allows both responder and patient live GPS coordinates and dispatch status updates on /api/sos/track/[token]", async () => {
    const { token, tokenHash, expiresAt } = createTrackingTokenPair();
    saveMemorySosEvent(
      {
        id: "SOS-LIVE-WEB-SHARE",
        firstName: "Aarav",
        status: "sent",
        isDrill: true,
        neededBedType: "ICU",
        latitude: 28.6129,
        longitude: 77.2295,
        locationAccuracy: 14,
        locationUpdatedAt: new Date().toISOString(),
        trackingExpiresAt: expiresAt.toISOString(),
        createdAt: new Date().toISOString(),
      },
      { trackingTokenHash: tokenHash, trackingUrl: `https://swasth.example.com/track/${token}` },
    );

    const postRes = await trackPost(
      new Request(`http://localhost/api/sos/track/${token}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          role: "responder",
          action: "dispatch",
          latitude: 28.6195,
          longitude: 77.219,
          responderLabel: "CATS Ambulance-07",
          isLive: true,
        }),
      }),
      { params: { token } },
    );
    const postJson = await postRes.json();
    expect(postRes.status).toBe(200);
    expect(postJson.ok).toBe(true);
    expect(postJson.status).toBe("dispatching");
    expect(postJson.responderLocation.latitude).toBe(28.6195);
    expect(postJson.responderLocation.responderLabel).toBe("CATS Ambulance-07");

    // Also update patient (user) live GPS coordinate directly on the live map endpoint
    const patientPostRes = await trackPost(
      new Request(`http://localhost/api/sos/track/${token}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          role: "patient",
          latitude: 28.6145,
          longitude: 77.2265,
          accuracy: 8,
        }),
      }),
      { params: { token } },
    );
    const patientPostJson = await patientPostRes.json();
    expect(patientPostRes.status).toBe(200);
    expect(patientPostJson.latitude).toBe(28.6145);
    expect(patientPostJson.longitude).toBe(77.2265);

    const getRes = await trackGet(
      new Request(`http://localhost/api/sos/track/${token}`),
      { params: { token } },
    );
    const getJson = await getRes.json();
    expect(getRes.status).toBe(200);
    expect(getJson.status).toBe("dispatching");
    expect(getJson.latitude).toBe(28.6145);
    expect(getJson.responderLocation.longitude).toBe(77.219);
    expect(getJson.responderEta?.distanceKm).toBeGreaterThan(0);
  });

  it("includes generated MP4 teleconsultation ad videos in public/videos", () => {
    const videoDir = path.join(process.cwd(), "public", "videos");
    for (const file of [
      "opd-cardiology-consult.mp4",
      "rural-phc-tele-triage.mp4",
      "accessible-sign-consult.mp4",
      "discharge-bed-followup.mp4",
    ]) {
      const fullPath = path.join(videoDir, file);
      expect(fs.existsSync(fullPath)).toBe(true);
      expect(fs.statSync(fullPath).size).toBeGreaterThan(50_000);
    }
  });
});
