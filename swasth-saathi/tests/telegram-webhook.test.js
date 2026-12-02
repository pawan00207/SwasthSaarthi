import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/prisma", () => ({
  getPrisma: vi.fn(() => null),
}));
vi.mock("../src/lib/supabase/server", () => ({
  getSupabaseAdmin: vi.fn(() => null),
}));
vi.mock("../src/lib/realtime-server", () => ({
  publishRealtime: vi.fn(async () => true),
}));

import { publishRealtime } from "../src/lib/realtime-server";
import { POST } from "../src/app/api/telegram/webhook/route";
import {
  clearMemorySosStoreForTests,
  getMemoryResponderLocation,
  getMemorySosEventById,
  saveMemorySosEvent,
} from "../src/lib/sos-live-store";

describe("Telegram webhook: buttons, reply-to location, and live edited_message location", () => {
  const originalFetch = globalThis.fetch;
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    clearMemorySosStoreForTests();
    process.env.TELEGRAM_BOT_TOKEN = "test-bot-token";
    process.env.TELEGRAM_WEBHOOK_SECRET = "my-secret-123";
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, result: { message_id: 999 } }),
    }));
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    process.env = { ...originalEnv };
  });

  it("rejects requests with an invalid X-Telegram-Bot-Api-Secret-Token header", async () => {
    const res = await POST(
      new Request("http://localhost/api/telegram/webhook", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-telegram-bot-api-secret-token": "wrong-secret",
        },
        body: JSON.stringify({ update_id: 1 }),
      }),
    );

    expect(res.status).toBe(401);
  });

  it("handles callback_query Acknowledge / Dispatching / Resolved and broadcasts live updates", async () => {
    saveMemorySosEvent({
      id: "SOS-LIVE-TEST-1",
      status: "active",
      telegramChatId: "-100123",
      telegramMessageId: "4455",
    });

    const res = await POST(
      new Request("http://localhost/api/telegram/webhook", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-telegram-bot-api-secret-token": "my-secret-123",
        },
        body: JSON.stringify({
          update_id: 10,
          callback_query: {
            id: "cq-1",
            data: "sos:dispatch:SOS-LIVE-TEST-1",
            message: {
              message_id: 4455,
              chat: { id: -100123, type: "supergroup" },
              text: "SOS ALERT ACTIVE",
            },
          },
        }),
      }),
    );

    const payload = await res.json();
    expect(res.status).toBe(200);
    expect(payload.status).toBe("dispatching");
    expect(getMemorySosEventById("SOS-LIVE-TEST-1")?.status).toBe("dispatching");
    expect(publishRealtime).toHaveBeenCalledWith(
      "sos-track-SOS-LIVE-TEST-1",
      "updated",
      expect.objectContaining({ eventId: "SOS-LIVE-TEST-1", status: "dispatching" }),
      { private: false },
    );
  });

  it("sends request_location reply keyboard in private chat on 'Share my location' callback", async () => {
    saveMemorySosEvent({
      id: "SOS-LIVE-PRIV-1",
      status: "active",
      telegramChatId: "777001",
      telegramMessageId: "501",
    });

    const res = await POST(
      new Request("http://localhost/api/telegram/webhook", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-telegram-bot-api-secret-token": "my-secret-123",
        },
        body: JSON.stringify({
          update_id: 11,
          callback_query: {
            id: "cq-share",
            data: "sos:shareloc:SOS-LIVE-PRIV-1",
            message: {
              message_id: 501,
              chat: { id: 777001, type: "private" },
            },
          },
        }),
      }),
    );

    expect(res.status).toBe(200);
    const sendCalls = globalThis.fetch.mock.calls.filter(([u]) => String(u).includes("/sendMessage"));
    expect(sendCalls).toHaveLength(1);
    const body = JSON.parse(sendCalls[0][1].body);
    expect(body.reply_markup?.keyboard?.[0]?.[0]?.request_location).toBe(true);
  });

  it("links message.location via reply_to_message.message_id and broadcasts responder coords", async () => {
    saveMemorySosEvent({
      id: "SOS-LIVE-REPLY-1",
      status: "active",
      telegramChatId: "-100999",
      telegramMessageId: "8801",
    });

    const res = await POST(
      new Request("http://localhost/api/telegram/webhook", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-telegram-bot-api-secret-token": "my-secret-123",
        },
        body: JSON.stringify({
          update_id: 12,
          message: {
            message_id: 8805,
            from: { id: 42, first_name: "Amit" },
            chat: { id: -100999, type: "group" },
            reply_to_message: { message_id: 8801 },
            location: { latitude: 28.6205, longitude: 77.2185, horizontal_accuracy: 12, live_period: 900 },
          },
        }),
      }),
    );

    const payload = await res.json();
    expect(res.status).toBe(200);
    expect(payload.handled).toBe("message_location");
    expect(payload.eventId).toBe("SOS-LIVE-REPLY-1");

    const savedLoc = getMemoryResponderLocation("SOS-LIVE-REPLY-1");
    expect(savedLoc.latitude).toBe(28.6205);
    expect(savedLoc.longitude).toBe(77.2185);
    expect(savedLoc.responderLabel).toBe("Responder (Amit)");
    expect(publishRealtime).toHaveBeenCalledWith(
      "sos-track-SOS-LIVE-REPLY-1",
      "responder_location",
      expect.objectContaining({
        eventId: "SOS-LIVE-REPLY-1",
        lat: 28.6205,
        lng: 77.2185,
      }),
      { private: false },
    );
  });

  it("links edited_message.location to the most recent open SOS event for that chat", async () => {
    saveMemorySosEvent({
      id: "SOS-LIVE-OLD",
      status: "resolved",
      telegramChatId: "-100555",
      telegramMessageId: "100",
      createdAt: "2026-11-26T08:00:00Z",
    });
    saveMemorySosEvent({
      id: "SOS-LIVE-OPEN",
      status: "dispatching",
      telegramChatId: "-100555",
      telegramMessageId: "200",
      createdAt: "2026-11-26T09:00:00Z",
    });

    const res = await POST(
      new Request("http://localhost/api/telegram/webhook", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-telegram-bot-api-secret-token": "my-secret-123",
        },
        body: JSON.stringify({
          update_id: 13,
          edited_message: {
            message_id: 215,
            edit_date: 1795700000,
            from: { id: 42, first_name: "Priya" },
            chat: { id: -100555, type: "group" },
            location: { latitude: 28.591, longitude: 77.211, live_period: 900 },
          },
        }),
      }),
    );

    const payload = await res.json();
    expect(res.status).toBe(200);
    expect(payload.handled).toBe("edited_message_location");
    expect(payload.eventId).toBe("SOS-LIVE-OPEN");
    expect(getMemoryResponderLocation("SOS-LIVE-OPEN")?.latitude).toBe(28.591);
  });
});
