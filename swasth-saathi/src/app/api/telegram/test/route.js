import { requireUser } from "../../../../lib/api-auth";
import { getPublicBaseUrl } from "../../../../lib/url";
import {
  createTrackingTokenPair,
  saveMemorySosEvent,
} from "../../../../lib/sos-live-store";
import {
  buildSosInlineKeyboard,
  isTelegramConfigured,
  notifyBedRequestTelegram,
  notifySosAlertTelegram,
  sendTelegramLocation,
  sendTelegramMessage,
} from "../../../../lib/telegram";

export const dynamic = "force-dynamic";

const ALLOWED_ADMIN_ROLES = new Set(["hospital_admin", "admin", "super_admin", "emergency_admin"]);
const ALLOWED_TYPES = new Set(["bed_request", "sos", "ping", "location"]);

export async function POST(request) {
  const context = await requireUser(request, { allowSupabaseFallback: true });
  if (context.response) return context.response;

  const role = String(context.profile?.role || "").toLowerCase();
  if (!ALLOWED_ADMIN_ROLES.has(role)) {
    return Response.json(
      { error: "Authorized administrator access required." },
      { status: 403 },
    );
  }

  const body = await request.json().catch(() => ({}));
  const type = String(body.type || "ping").trim().toLowerCase();
  if (!ALLOWED_TYPES.has(type)) {
    return Response.json(
      { error: "Invalid test type. Use 'bed_request', 'sos', 'location', or 'ping'." },
      { status: 400 },
    );
  }

  if (!isTelegramConfigured({ emergency: type === "sos" || type === "location" })) {
    return Response.json(
      {
        ok: false,
        configured: false,
        provider: "telegram",
        type,
        error: "Telegram credentials (TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID) are not configured.",
      },
      { status: 503 },
    );
  }

  const nowIso = new Date().toISOString();
  const origin = getPublicBaseUrl(request);
  let result;
  let generatedTrackingUrl = null;
  let generatedTrackingToken = null;

  if (type === "bed_request") {
    const allowedBedTypes = ["ICU", "Oxygen", "General", "Ventilator", "Pediatric"];
    const bedType = allowedBedTypes.includes(body.bedType) ? body.bedType : "ICU";
    const hospitalName = typeof body.hospitalName === "string" && body.hospitalName.trim()
      ? body.hospitalName.trim().slice(0, 120)
      : "AIIMS New Delhi";

    result = await notifyBedRequestTelegram({
      bedRequest: {
        id: `REQ-TEST-${Date.now()}`,
        bedType,
        status: "pending",
        createdAt: nowIso,
      },
      hospitalName,
      prisma: context.prisma,
      dedupeKey: null,
    });
  } else if (type === "sos") {
    const locationShared = body.shareLocation === false ? false : true;
    const rawLat = locationShared && body.latitude != null ? Number(body.latitude) : 28.6129;
    const rawLng = locationShared && body.longitude != null ? Number(body.longitude) : 77.2295;
    const latitude = Number.isFinite(rawLat) && rawLat >= -90 && rawLat <= 90 ? rawLat : 28.6129;
    const longitude = Number.isFinite(rawLng) && rawLng >= -180 && rawLng <= 180 ? rawLng : 77.2295;
    const addressText = locationShared && typeof body.addressText === "string" && body.addressText.trim()
      ? body.addressText.trim().slice(0, 200)
      : "AIIMS / India Gate Test Dispatch Corridor, New Delhi";

    const { token, tokenHash, expiresAt } = createTrackingTokenPair();
    generatedTrackingToken = token;
    generatedTrackingUrl = origin ? `${origin}/track/${token}` : `/track/${token}`;
    const sosEvent = {
      id: `SOS-LIVE-TEST-${Date.now()}`,
      firstName: "Drill",
      status: "sent",
      isDrill: true,
      neededBedType: "ICU",
      latitude,
      longitude,
      locationAccuracy: 12,
      locationUpdatedAt: nowIso,
      addressText,
      trackingExpiresAt: expiresAt.toISOString(),
      createdAt: nowIso,
    };

    result = await notifySosAlertTelegram({
      sosEvent,
      locationShared,
      trackingUrl: generatedTrackingUrl,
      prisma: context.prisma,
      dedupeKey: null,
    });

    saveMemorySosEvent(sosEvent, {
      trackingTokenHash: tokenHash,
      trackingUrl: generatedTrackingUrl,
      telegramMessageId: result?.messageId || null,
      telegramChatId: result?.chatId || null,
    });
  } else if (type === "location") {
    const lat = Number.isFinite(Number(body.latitude)) ? Number(body.latitude) : 28.5672;
    const lng = Number.isFinite(Number(body.longitude)) ? Number(body.longitude) : 77.21;
    const { token, tokenHash, expiresAt } = createTrackingTokenPair();
    generatedTrackingToken = token;
    generatedTrackingUrl = origin ? `${origin}/track/${token}` : `/track/${token}`;
    const eventId = `SOS-LIVE-LOC-${Date.now()}`;

    const locResult = await sendTelegramLocation({
      latitude: lat,
      longitude: lng,
      emergency: true,
      prisma: context.prisma,
    });

    const linkResult = await sendTelegramMessage({
      text: [
        "📍 Live Location Share Test (Swasth Saathi)",
        `Coordinates: ${lat.toFixed(4)}, ${lng.toFixed(4)}`,
        `Open Live Website Tracker: ${generatedTrackingUrl}`,
      ].join("\n"),
      emergency: true,
      messageType: "telegram_test_location_link",
      replyMarkup: buildSosInlineKeyboard(eventId, { trackingUrl: generatedTrackingUrl }),
      summary: `Live tracking test link (${lat.toFixed(4)}, ${lng.toFixed(4)})`,
      prisma: context.prisma,
    });

    saveMemorySosEvent(
      {
        id: eventId,
        firstName: "Location",
        status: "dispatching",
        isDrill: true,
        neededBedType: "ICU",
        latitude: lat,
        longitude: lng,
        locationAccuracy: 10,
        locationUpdatedAt: nowIso,
        addressText: "AIIMS Emergency Gate, New Delhi",
        trackingExpiresAt: expiresAt.toISOString(),
        createdAt: nowIso,
      },
      {
        trackingTokenHash: tokenHash,
        trackingUrl: generatedTrackingUrl,
        telegramMessageId: linkResult?.messageId || locResult?.messageId || null,
        telegramChatId: linkResult?.chatId || null,
      },
    );

    result = linkResult?.ok ? linkResult : locResult;
  } else {
    result = await sendTelegramMessage({
      text: `Swasth Saathi Admin Test: Telegram notification service is connected (${nowIso}).`,
      messageType: "telegram_test",
      prisma: context.prisma,
    });
  }

  return Response.json(
    {
      ok: result.ok,
      configured: result.configured,
      provider: "telegram",
      type,
      status: result.status,
      recipientMask: result.recipientMask,
      messageId: result.messageId ?? null,
      trackingUrl: generatedTrackingUrl,
      trackingToken: generatedTrackingToken,
    },
    { status: result.ok ? 200 : 502 },
  );
}
