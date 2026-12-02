import { requireUser } from "../../../../lib/api-auth";
import { getPrisma } from "../../../../lib/prisma";
import { getSupabaseAdmin } from "../../../../lib/supabase/server";
import { sendTelegramLocation } from "../../../../lib/telegram";
import { processTelegramWebhookUpdate } from "../../../../lib/telegram-webhook";
import { computeBestHospitalRoutes } from "../../../../lib/sos-routing";
import {
  createTrackingTokenPair,
  getLatestMemorySosEvent,
  getMemorySosEventById,
  saveMemorySosEvent,
} from "../../../../lib/sos-live-store";

export const dynamic = "force-dynamic";

const ALLOWED_ADMIN_ROLES = new Set(["hospital_admin", "admin", "super_admin", "emergency_admin"]);

export async function POST(request) {
  const supabase = getSupabaseAdmin();
  let prisma = getPrisma();
  const hasAuthHeader = Boolean(request.headers.get("authorization"));
  let isAuthorizedAdmin = !supabase;

  if (supabase && hasAuthHeader) {
    const context = await requireUser(request, { allowSupabaseFallback: true });
    if (context.response) return context.response;
    const role = String(context.profile?.role || "").toLowerCase();
    if (!ALLOWED_ADMIN_ROLES.has(role)) {
      return Response.json({ error: "Authorized administrator access required." }, { status: 403 });
    }
    prisma = context.prisma || prisma;
    isAuthorizedAdmin = true;
  }

  const body = await request.json().catch(() => ({}));
  const latRaw = body.latitude != null ? Number(body.latitude) : 28.6195;
  const lngRaw = body.longitude != null ? Number(body.longitude) : 77.219;
  const lat = Number.isFinite(latRaw) && latRaw >= -90 && latRaw <= 90 ? Number(latRaw.toFixed(6)) : 28.6195;
  const lng = Number.isFinite(lngRaw) && lngRaw >= -180 && lngRaw <= 180 ? Number(lngRaw.toFixed(6)) : 77.219;
  const responderLabel = String(body.responderLabel || "Ambulance-04 (Admin Sim)").trim().slice(0, 32) || "Responder";
  const requestedEventId = String(body.eventId || "").trim();
  const sendTelegramPin = Boolean(body.sendTelegramPin);

  if (sendTelegramPin && !isAuthorizedAdmin) {
    return Response.json(
      { error: "Sign in as an authorized administrator on /auth to send live Telegram pins." },
      { status: 401 },
    );
  }

  let targetEvent = requestedEventId ? getMemorySosEventById(requestedEventId) : null;
  if (!targetEvent && requestedEventId && prisma && !requestedEventId.startsWith("SOS-LIVE-")) {
    targetEvent = await prisma.sosEvent.findUnique({ where: { id: requestedEventId } }).catch(() => null);
  }
  if (!targetEvent && supabase && typeof supabase.from === "function") {
    try {
      const query = requestedEventId && !requestedEventId.startsWith("SOS-LIVE-")
        ? supabase.from("sos_events").select("*").eq("id", requestedEventId).maybeSingle()
        : supabase
            .from("sos_events")
            .select("*")
            .neq("status", "resolved")
            .order("created_at", { ascending: false })
            .limit(1);
      const { data } = await query;
      const row = Array.isArray(data) ? data[0] : data;
      if (row?.id) {
        targetEvent = {
          id: row.id,
          status: row.status,
          isDrill: Boolean(row.is_drill ?? row.isDrill),
          telegramChatId: row.telegram_chat_id,
          latitude: row.latitude,
          longitude: row.longitude,
        };
      }
    } catch {
      // Fall back to memory/drill creation
    }
  }
  if (!targetEvent && !requestedEventId) {
    targetEvent = getLatestMemorySosEvent();
  }

  if (targetEvent && !isAuthorizedAdmin && !targetEvent.isDrill && !String(targetEvent.id).startsWith("SOS-LIVE-")) {
    return Response.json(
      { error: "Administrator sign-in is required to simulate updates on a live non-drill SOS event." },
      { status: 401 },
    );
  }

  let createdToken = null;
  if (!targetEvent) {
    // Bootstrap a Drill SOS event so admins can verify the full responder flow in one click
    const patientLat = 28.6129;
    const patientLng = 77.2295;
    const routingResult = await computeBestHospitalRoutes({
      lat: patientLat,
      lng: patientLng,
      neededBedType: "ICU",
      maxCandidates: 5,
    });
    const best = routingResult.bestHospital;
    const { token, tokenHash, expiresAt } = createTrackingTokenPair();
    createdToken = token;

    targetEvent = saveMemorySosEvent(
      {
        id: `SOS-LIVE-SIM-${Date.now()}`,
        firstName: "Drill",
        status: "dispatching",
        isDrill: true,
        latitude: patientLat,
        longitude: patientLng,
        locationAccuracy: 15,
        locationUpdatedAt: new Date().toISOString(),
        addressText: "Admin Simulation Baseline (India Gate, New Delhi)",
        neededBedType: "ICU",
        hospitalName: best?.name || null,
        routeSummary: best
          ? {
              bestHospitalId: best.id,
              bestHospitalName: best.name,
              bestHospitalLat: best.lat,
              bestHospitalLng: best.lng,
              etaMinutes: best.etaMinutes ?? null,
              distanceKm: best.distanceKm ?? null,
              label: best.label,
              whyThisHospital: best.whyThisHospital || [],
              provider: routingResult.provider,
              providerLabel: routingResult.providerLabel,
              liveTraffic: Boolean(routingResult.liveTraffic),
              trafficLabel: routingResult.trafficLabel,
              alternatives: (routingResult.alternatives || []).slice(0, 3),
              updatedAt: new Date().toISOString(),
            }
          : null,
        trackingExpiresAt: expiresAt.toISOString(),
        createdAt: new Date().toISOString(),
      },
      { trackingTokenHash: tokenHash, telegramChatId: "admin-sim-chat" },
    );
  }

  const simulatedUpdate = {
    update_id: Date.now(),
    edited_message: {
      message_id: Math.floor(Date.now() / 1000),
      chat: { id: targetEvent.telegramChatId || -100001 },
      from: { id: 999999, first_name: responderLabel },
      location: {
        latitude: lat,
        longitude: lng,
        horizontal_accuracy: 12,
      },
    },
  };

  const webhookResult = await processTelegramWebhookUpdate({
    update: simulatedUpdate,
    prisma,
    supabase,
    explicitEventId: targetEvent.id,
  });

  let telegramPin = null;
  if (sendTelegramPin) {
    telegramPin = await sendTelegramLocation({
      latitude: lat,
      longitude: lng,
      emergency: true,
      prisma,
    });
  }

  return Response.json(
    {
      ok: Boolean(webhookResult.body?.ok),
      eventId: targetEvent.id,
      createdDrillEvent: Boolean(createdToken),
      trackingToken: createdToken,
      trackingUrl: createdToken ? `/track/${createdToken}` : null,
      responderLocation: webhookResult.body?.responderLocation || null,
      telegramPin: telegramPin
        ? { ok: telegramPin.ok, status: telegramPin.status, recipientMask: telegramPin.recipientMask }
        : null,
      simulatedAt: new Date().toISOString(),
    },
    { status: webhookResult.status },
  );
}
