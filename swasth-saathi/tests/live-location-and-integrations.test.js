import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildSupabasePostgresFilters,
  formatRelativeTrackerAge,
  reconcileLiveTrackingDelta,
} from "../src/lib/live-location-map";

const requireUserMock = vi.fn();
const generateContentMock = vi.fn();
const sendWhatsAppMock = vi.fn();

vi.mock("../src/lib/api-auth", () => ({
  requireUser: requireUserMock,
}));

vi.mock("../src/lib/whatsapp/provider", () => ({
  getActiveWhatsAppProviderName: () => "twilio",
  isWhatsAppConfigured: () => true,
  sendWhatsAppMessage: sendWhatsAppMock,
}));

vi.mock("../src/lib/prisma", () => ({
  getPrisma: () => null,
}));

vi.mock("@google/genai", () => ({
  GoogleGenAI: class MockGoogleGenAI {
    models = {
      generateContent: generateContentMock,
    };
  },
}));

describe("LiveLocationMap state & Supabase Realtime helpers", () => {
  it("builds Supabase postgres_changes filters using event_id for persistent SOS UUIDs", () => {
    expect(buildSupabasePostgresFilters("uuid-1234")).toEqual({
      sosEventFilter: "id=eq.uuid-1234",
      responderLocationFilter: "event_id=eq.uuid-1234",
    });
    expect(buildSupabasePostgresFilters("SOS-LIVE-1234")).toBeNull();
  });

  it("reconciles patient_location, responder_location, and status deltas immutably", () => {
    const initial = {
      eventId: "uuid-1234",
      status: "sent",
      latitude: 28.61,
      longitude: 77.2,
      locationAccuracy: 20,
      responderLocation: null,
    };

    const withPatient = reconcileLiveTrackingDelta(initial, {
      event: "patient_location",
      payload: { lat: 28.625, lng: 77.215, accuracy: 8, updatedAt: "2026-12-01T10:00:00Z" },
    });
    expect(withPatient.latitude).toBe(28.625);
    expect(withPatient.longitude).toBe(77.215);
    expect(withPatient.locationAccuracy).toBe(8);

    const withResponder = reconcileLiveTrackingDelta(withPatient, {
      event: "responder_location",
      payload: {
        latitude: 28.63,
        longitude: 77.22,
        responderLabel: "Ambulance-07",
        updatedAt: "2026-12-01T10:01:00Z",
      },
    });
    expect(withResponder.responderLocation?.latitude).toBe(28.63);
    expect(withResponder.responderLocation?.responderLabel).toBe("Ambulance-07");

    const withStatus = reconcileLiveTrackingDelta(withResponder, {
      event: "updated",
      payload: { status: "dispatched" },
    });
    expect(withStatus.status).toBe("dispatched");
  });

  it("formats tracker timestamp age reliably", () => {
    const base = new Date("2026-12-01T10:00:00Z").getTime();
    expect(formatRelativeTrackerAge("2026-12-01T09:59:58Z", base)).toBe("just now");
    expect(formatRelativeTrackerAge("2026-12-01T09:59:35Z", base)).toBe("25 sec ago");
    expect(formatRelativeTrackerAge("2026-12-01T09:57:00Z", base)).toBe("3 min ago");
  });
});

describe("JaaS room-token & WhatsApp Admin Auth & Gemini Live OCR", () => {
  const prevEnv = {
    JAAS_APP_ID: process.env.JAAS_APP_ID,
    JAAS_API_KEY_ID: process.env.JAAS_API_KEY_ID,
    JAAS_PRIVATE_KEY: process.env.JAAS_PRIVATE_KEY,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    DHRS_API_URL: process.env.DHRS_API_URL,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.JAAS_APP_ID = "vpaas-magic-cookie-test";
    delete process.env.JAAS_API_KEY_ID;
    delete process.env.JAAS_PRIVATE_KEY;
    process.env.GEMINI_API_KEY = "test-gemini-key";
    delete process.env.DHRS_API_URL;
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("allows live JaaS room join URL when JAAS_APP_ID is configured for authenticated participant", async () => {
    const { GET, POST } = await import("../src/app/api/teleconsult/room-token/route");
    const cfgRes = await GET();
    const cfg = await cfgRes.json();
    expect(cfg.privateRoomsConfigured).toBe(true);
    expect(cfg.signedJwtConfigured).toBe(false);

    requireUserMock.mockResolvedValueOnce({
      user: { id: "user-patient-1", email: "patient@example.com", user_metadata: {} },
      profile: { role: "patient" },
      prisma: {
        appointment: {
          findUnique: vi.fn().mockResolvedValue({
            id: "apt-1",
            patientId: "user-patient-1",
            roomName: "SwasthRoom-123",
            status: "confirmed",
            startsAt: new Date(Date.now() + 300_000),
            doctor: { userId: "user-doc-1" },
          }),
        },
      },
    });

    const postRes = await POST(
      new Request("http://localhost:3000/api/teleconsult/room-token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ appointmentId: "apt-1" }),
      }),
    );
    expect(postRes.status).toBe(200);
    const json = await postRes.json();
    expect(json.roomUrl).toBe("https://8x8.vc/vpaas-magic-cookie-test/SwasthRoom-123");
    expect(json.signedJwt).toBe(false);
  });

  it("enforces admin role authorization on /api/whatsapp/test", async () => {
    const { POST } = await import("../src/app/api/whatsapp/test/route");

    requireUserMock.mockResolvedValueOnce({
      response: Response.json({ error: "Sign in to continue." }, { status: 401 }),
    });
    const unauth = await POST(
      new Request("http://localhost:3000/api/whatsapp/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ to: "+919876543210" }),
      }),
    );
    expect(unauth.status).toBe(401);

    requireUserMock.mockResolvedValueOnce({
      user: { id: "u1" },
      profile: { role: "patient" },
    });
    const forbidden = await POST(
      new Request("http://localhost:3000/api/whatsapp/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ to: "+919876543210" }),
      }),
    );
    expect(forbidden.status).toBe(403);

    requireUserMock.mockResolvedValueOnce({
      user: { id: "admin-1" },
      profile: { role: "admin" },
    });
    sendWhatsAppMock.mockResolvedValueOnce({ ok: true, status: "sent", provider: "twilio" });
    const allowed = await POST(
      new Request("http://localhost:3000/api/whatsapp/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ to: "+919876543210" }),
      }),
    );
    expect(allowed.status).toBe(200);
    expect(sendWhatsAppMock).toHaveBeenCalledTimes(1);
  });

  it("extracts real text via Gemini in /api/dhrs/reports/ocr instead of dummy placeholder string", async () => {
    const { POST } = await import("../src/app/api/dhrs/[...path]/route");

    const missingFileRes = await POST(
      new Request("http://localhost:3000/api/dhrs/reports/ocr", {
        method: "POST",
        body: new FormData(),
      }),
      { params: { path: ["reports", "ocr"] } },
    );
    expect(missingFileRes.status).toBe(400);

    generateContentMock.mockResolvedValueOnce({
      text: JSON.stringify({
        extractedText: "Hemoglobin: 13.8 g/dL, Fasting Glucose: 94 mg/dL",
        confidence: 0.96,
      }),
    });

    const form = new FormData();
    form.append("report", new File([new Uint8Array([137, 80, 78, 71])], "lab.png", { type: "image/png" }));

    const ocrRes = await POST(
      new Request("http://localhost:3000/api/dhrs/reports/ocr", {
        method: "POST",
        body: form,
      }),
      { params: { path: ["reports", "ocr"] } },
    );
    expect(ocrRes.status).toBe(200);
    const data = await ocrRes.json();
    expect(data.mode).toBe("gemini-ocr");
    expect(data.extractedText).toContain("Hemoglobin: 13.8 g/dL");
    expect(data.confidence).toBe(0.96);
  });

  it("fetches hospital status and builds summary using HOSPITAL_BED_API_URL and HOSPITAL_BED_API_KEY", async () => {
    process.env.HOSPITAL_BED_API_URL = "https://hms.example.test/api/beds";
    process.env.HOSPITAL_BED_API_KEY = "hms-live-secret-key";

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          hospitals: [
            { id: "h1", name: "AIIMS Live", city: "New Delhi", icu: 8, oxygen: 20, ventilator: 4, pediatric: 2, general: 40 },
            { id: "h2", name: "Safdarjung Live", city: "New Delhi", icu: 0, oxygen: 2, ventilator: 0, pediatric: 0, general: 3 },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const { fetchHospitalBedAvailability } = await import("../src/lib/hospital-bed-service");
    const result = await fetchHospitalBedAvailability();

    expect(result.ok).toBe(true);
    expect(result.hospitals).toHaveLength(2);
    expect(result.summary.icu).toBe(8);
    expect(result.summary.oxygen).toBe(22);
    expect(result.summary.availableHospitals).toBe(1);
    expect(result.summary.limitedHospitals).toBe(1);
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://hms.example.test/api/beds",
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: "Bearer hms-live-secret-key",
          "x-api-key": "hms-live-secret-key",
        }),
      }),
    );

    fetchSpy.mockRestore();
    delete process.env.HOSPITAL_BED_API_URL;
    delete process.env.HOSPITAL_BED_API_KEY;
  });
});
