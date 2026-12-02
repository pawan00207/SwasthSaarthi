import { createHash } from "node:crypto";
import { getPrisma } from "../../../../../lib/prisma";
import { getSupabaseAdmin } from "../../../../../lib/supabase/server";
import { publishRealtime } from "../../../../../lib/realtime-server";
import {
  getMemoryResponderLocation,
  getMemorySosEventByToken,
  saveMemorySosEvent,
} from "../../../../../lib/sos-live-store";
import { persistResponderLocation } from "../../../../../lib/telegram-webhook";
import { syncTelegramUpdatesIfNoWebhook } from "../../../../../lib/telegram-poller";
import { computeDrivingRoute } from "../../../../../lib/sos-routing";
import { haversineDistanceKm } from "../../../../../lib/sos-scoring";

export const dynamic = "force-dynamic";

async function resolveTrackRecord(token) {
  const prisma = getPrisma();
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const now = new Date();

  let sos = null;
  let responderLoc = null;

  if (prisma) {
    try {
      sos = await prisma.sosEvent.findUnique({
        where: { trackingTokenHash: tokenHash },
        include: {
          profile: { select: { displayName: true } },
          hospital: { select: { name: true, latitude: true, longitude: true } },
          responderLocations: {
            orderBy: { updatedAt: "desc" },
            take: 1,
          },
        },
      });
      if (sos?.responderLocations?.[0]) {
        const r = sos.responderLocations[0];
        responderLoc = {
          eventId: sos.id,
          responderLabel: r.responderLabel,
          latitude: r.latitude,
          longitude: r.longitude,
          accuracy: r.accuracy,
          isLive: r.isLive,
          updatedAt: r.updatedAt.toISOString(),
        };
      }
    } catch {
      sos = null;
    }
  }

  if (!sos) {
    const supabase = getSupabaseAdmin();
    if (supabase && typeof supabase.from === "function") {
      try {
        const { data: sbRow } = await supabase
          .from("sos_events")
          .select("*")
          .eq("tracking_token_hash", tokenHash)
          .maybeSingle();
        if (sbRow?.id) {
          sos = {
            id: sbRow.id,
            status: sbRow.status || "sent",
            isDrill: Boolean(sbRow.is_drill),
            neededBedType: sbRow.needed_bed_type || "ICU",
            latitude: sbRow.latitude ?? null,
            longitude: sbRow.longitude ?? null,
            locationAccuracy: sbRow.location_accuracy ?? null,
            locationUpdatedAt: sbRow.location_updated_at || null,
            addressText: sbRow.address_text || null,
            hospitalName: sbRow.route_summary?.bestHospitalName || null,
            routeSummary: sbRow.route_summary || null,
            telegramChatId: sbRow.telegram_chat_id || null,
            trackingExpiresAt: sbRow.tracking_expires_at || null,
            trackingRevokedAt: sbRow.tracking_revoked_at || null,
            updatedAt: sbRow.updated_at || sbRow.created_at,
          };
        }
      } catch {
        // Fall through to memory store
      }
    }
  }

  const mem = getMemorySosEventByToken(token);
  if (!sos && mem) {
    sos = mem;
  }
  if (!sos) {
    return { error: "Tracking link is invalid, expired, or closed.", status: 404 };
  }

  const revokedAt = sos.trackingRevokedAt ? new Date(sos.trackingRevokedAt) : null;
  const expiresAt = sos.trackingExpiresAt ? new Date(sos.trackingExpiresAt) : null;
  if ((revokedAt && revokedAt <= now) || (expiresAt && expiresAt <= now)) {
    return { error: "Tracking link is invalid, expired, or closed.", status: 404 };
  }

  const memResponder = getMemoryResponderLocation(sos.id);
  if (
    !responderLoc ||
    (memResponder?.updatedAt && new Date(memResponder.updatedAt) > new Date(responderLoc.updatedAt || 0))
  ) {
    responderLoc = memResponder || responderLoc;
  }

  return { prisma, sos, mem, responderLoc, expiresAt, now };
}

async function buildTrackingResponsePayload({ sos, mem, responderLoc, expiresAt, now }) {
  let responderEta = null;
  const patientLat = mem?.latitude ?? sos.latitude ?? null;
  const patientLng = mem?.longitude ?? sos.longitude ?? null;

  if (
    responderLoc &&
    Number.isFinite(Number(responderLoc.latitude)) &&
    Number.isFinite(Number(responderLoc.longitude)) &&
    patientLat != null &&
    patientLng != null &&
    Number.isFinite(Number(patientLat)) &&
    Number.isFinite(Number(patientLng))
  ) {
    const route = await computeDrivingRoute({
      originLat: responderLoc.latitude,
      originLng: responderLoc.longitude,
      destLat: Number(patientLat),
      destLng: Number(patientLng),
    }).catch(() => null);
    if (route?.alternatives?.[0]) {
      responderEta = {
        distanceKm: route.alternatives[0].distanceKm,
        etaMinutes: route.alternatives[0].etaMinutes,
        providerLabel: route.providerLabel,
        liveTraffic: Boolean(route.liveTraffic),
        trafficLabel: route.trafficLabel,
        coordinates: route.alternatives[0].coordinates,
      };
    } else {
      responderEta = {
        distanceKm: Number(
          haversineDistanceKm(responderLoc.latitude, responderLoc.longitude, Number(patientLat), Number(patientLng)).toFixed(1),
        ),
        etaMinutes: null,
        providerLabel: "Straight-line distance",
        liveTraffic: false,
        trafficLabel: "No live traffic data",
        coordinates: [],
      };
    }
  }

  const firstName = (sos.profile?.displayName || sos.firstName || "Patient").trim().split(/\s+/)[0];
  const rawUpdatedAt = mem?.updatedAt || sos.updatedAt || now;
  const updatedAtIso = rawUpdatedAt instanceof Date ? rawUpdatedAt.toISOString() : String(rawUpdatedAt);

  return {
    eventId: sos.id,
    firstName,
    status: mem?.status || sos.status,
    isDrill: Boolean(sos.isDrill),
    neededBedType: sos.neededBedType,
    latitude: patientLat,
    longitude: patientLng,
    locationAccuracy: mem?.locationAccuracy ?? sos.locationAccuracy ?? null,
    locationUpdatedAt:
      mem?.locationUpdatedAt ??
      (sos.locationUpdatedAt instanceof Date ? sos.locationUpdatedAt.toISOString() : sos.locationUpdatedAt ?? null),
    addressText: sos.addressText || null,
    hospitalName: sos.hospital?.name || sos.hospitalName || sos.routeSummary?.bestHospitalName || null,
    routeSummary: mem?.routeSummary || sos.routeSummary || null,
    responderLocation: responderLoc,
    responderEta,
    updatedAt: updatedAtIso,
    expiresAt: expiresAt ? expiresAt.toISOString() : null,
  };
}

export async function GET(request, { params }) {
  const prisma = getPrisma();
  const supabase = getSupabaseAdmin();
  // Pull any queued Telegram callbacks/location replies when running without webhook
  await syncTelegramUpdatesIfNoWebhook({ prisma, supabase }).catch(() => {});

  const resolved = await resolveTrackRecord(params.token);
  if (resolved.error) {
    return Response.json({ error: resolved.error }, { status: resolved.status });
  }

  const payload = await buildTrackingResponsePayload(resolved);
  return Response.json(payload, { headers: { "Cache-Control": "no-store" } });
}

async function handleTrackMutation(request, { params }) {
  const resolved = await resolveTrackRecord(params.token);
  if (resolved.error) {
    return Response.json({ error: resolved.error }, { status: resolved.status });
  }

  const body = await request.json().catch(() => ({}));
  const action = String(body.action || "").trim().toLowerCase();
  const prisma = resolved.prisma || getPrisma();
  const supabase = getSupabaseAdmin();
  const eventId = resolved.sos.id;
  const now = new Date();
  const nowIso = now.toISOString();

  let latestResponder = resolved.responderLoc;

  if (["acknowledge", "dispatch", "resolve"].includes(action)) {
    const nextStatus = action === "acknowledge" ? "acknowledged" : action === "dispatch" ? "dispatching" : "resolved";
    if (prisma && !String(eventId).startsWith("SOS-LIVE-")) {
      await prisma.sosEvent
        .update({
          where: { id: eventId },
          data: {
            status: nextStatus,
            ...(nextStatus === "acknowledged" ? { acknowledgedAt: now } : {}),
            ...(nextStatus === "resolved" ? { resolvedAt: now } : {}),
          },
        })
        .catch(() => {});
    }
    if (supabase && !String(eventId).startsWith("SOS-LIVE-")) {
      await supabase
        .from("sos_events")
        .update({ status: nextStatus })
        .eq("id", eventId)
        .catch(() => {});
    }
    saveMemorySosEvent({
      ...(resolved.mem || resolved.sos),
      id: eventId,
      status: nextStatus,
      updatedAt: nowIso,
    });

    await Promise.all([
      publishRealtime(`sos-track-${eventId}`, "updated", { eventId, status: nextStatus, updatedAt: nowIso }, { private: false }),
      publishRealtime(`sos-event-${eventId}`, "updated", { eventId, status: nextStatus, updatedAt: nowIso }, { private: true }),
    ]);
  }

  const hasCoords = body.latitude != null && body.longitude != null;
  if (hasCoords) {
    const lat = Number(body.latitude);
    const lng = Number(body.longitude);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
      return Response.json({ error: "Valid latitude and longitude are required." }, { status: 400 });
    }
    const accuracy = body.accuracy != null && Number.isFinite(Number(body.accuracy)) ? Number(body.accuracy) : null;
    const role = String(body.role || "responder").toLowerCase();

    if (role === "patient") {
      if (prisma && !String(eventId).startsWith("SOS-LIVE-")) {
        await prisma.sosEvent
          .update({
            where: { id: eventId },
            data: { latitude: lat, longitude: lng, locationAccuracy: accuracy ?? undefined, locationUpdatedAt: now },
          })
          .catch(() => {});
      }
      if (supabase && !String(eventId).startsWith("SOS-LIVE-")) {
        await supabase
          .from("sos_events")
          .update({
            latitude: lat,
            longitude: lng,
            location_accuracy: accuracy ?? undefined,
            location_updated_at: nowIso,
          })
          .eq("id", eventId)
          .catch(() => {});
      }
      saveMemorySosEvent({
        ...(resolved.mem || resolved.sos),
        id: eventId,
        latitude: lat,
        longitude: lng,
        locationAccuracy: accuracy,
        locationUpdatedAt: nowIso,
        updatedAt: nowIso,
      });
      await Promise.all([
        publishRealtime(`sos-track-${eventId}`, "patient_location", { eventId, lat, lng, updatedAt: nowIso }, { private: false }),
        publishRealtime(`sos-event-${eventId}`, "patient_location", { eventId, lat, lng, updatedAt: nowIso }, { private: true }),
      ]);
    } else {
      const responderLabel = String(body.responderLabel || "Ambulance / Responder (Website GPS)").trim().slice(0, 48);
      latestResponder = await persistResponderLocation({
        prisma,
        supabase,
        eventId,
        chatId: resolved.sos.telegramChatId || null,
        lat,
        lng,
        accuracy,
        isLive: body.isLive !== false,
        responderLabel,
      });
    }
  } else if (!["acknowledge", "dispatch", "resolve"].includes(action)) {
    return Response.json({ error: "Provide latitude/longitude or valid status action." }, { status: 400 });
  }

  const refreshed = await resolveTrackRecord(params.token);
  if (refreshed.error) {
    return Response.json({ error: refreshed.error }, { status: refreshed.status });
  }
  if (latestResponder && !refreshed.responderLoc) {
    refreshed.responderLoc = latestResponder;
  }
  const payload = await buildTrackingResponsePayload(refreshed);
  return Response.json({ ok: true, ...payload }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request, context) {
  return handleTrackMutation(request, context);
}

export async function PATCH(request, context) {
  return handleTrackMutation(request, context);
}
