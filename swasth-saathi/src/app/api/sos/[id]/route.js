import { requireUser } from "../../../../lib/api-auth";
import { writeAuditLog } from "../../../../lib/audit";
import { publishRealtime } from "../../../../lib/realtime-server";
import { notifySosHospitalPreAlertTelegram } from "../../../../lib/telegram";
import { sendWhatsAppMessage } from "../../../../lib/whatsapp/provider";
import { getLiveHospitals } from "../../../../lib/hospital-inventory";
import {
  getMemorySosEventById,
  hashTrackingToken,
  saveMemorySosEvent,
} from "../../../../lib/sos-live-store";

async function authorizeMemoryOrUser(request, eventId, trackingToken) {
  const memEvent = getMemorySosEventById(eventId);
  if (trackingToken && memEvent?.trackingTokenHash) {
    if (hashTrackingToken(trackingToken) === memEvent.trackingTokenHash) {
      return { authorized: true, memEvent, context: null };
    }
  }
  const context = await requireUser(request, { allowSupabaseFallback: true });
  if (!context.response) {
    return { authorized: true, memEvent, context };
  }
  return { authorized: false, response: context.response, memEvent, context };
}

export async function PATCH(request, { params }) {
  const body = await request.json().catch(() => ({}));
  const action = String(body.action || "");
  const trackingToken = typeof body.trackingToken === "string" ? body.trackingToken.trim() : "";

  const auth = await authorizeMemoryOrUser(request, params.id, trackingToken);
  if (!auth.authorized) return auth.response;

  const context = auth.context;
  const prisma = context?.prisma || null;
  const userId = context?.user?.id || null;

  let sos = null;
  if (prisma && userId && !String(params.id).startsWith("SOS-LIVE-")) {
    try {
      sos = await prisma.sosEvent.findFirst({
        where: { id: params.id, userId },
      });
    } catch {
      sos = null;
    }
  }
  if (!sos) {
    sos = auth.memEvent || getMemorySosEventById(params.id);
  }
  if (!sos) return Response.json({ error: "SOS event not found." }, { status: 404 });

  if (action === "update-location") {
    const lat = Number(body.latitude);
    const lng = Number(body.longitude);
    const accuracy = body.accuracy != null ? Number(body.accuracy) : null;
    if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
      return Response.json({ error: "Valid latitude and longitude are required." }, { status: 400 });
    }
    const now = new Date();
    const nowIso = now.toISOString();

    let updated = {
      ...sos,
      latitude: lat,
      longitude: lng,
      locationAccuracy: Number.isFinite(accuracy) ? accuracy : sos.locationAccuracy ?? null,
      locationUpdatedAt: nowIso,
      updatedAt: nowIso,
    };

    if (prisma && !String(sos.id).startsWith("SOS-LIVE-")) {
      try {
        const dbUpdated = await prisma.sosEvent.update({
          where: { id: sos.id },
          data: {
            latitude: lat,
            longitude: lng,
            locationAccuracy: Number.isFinite(accuracy) ? accuracy : undefined,
            locationUpdatedAt: now,
          },
        });
        updated = dbUpdated;
      } catch {
        // Use memory update
      }
    }

    saveMemorySosEvent({
      ...sos,
      latitude: lat,
      longitude: lng,
      locationAccuracy: Number.isFinite(accuracy) ? accuracy : sos.locationAccuracy ?? null,
      locationUpdatedAt: nowIso,
      updatedAt: nowIso,
    });

    const rtPayload = {
      eventId: sos.id,
      lat,
      lng,
      updatedAt: nowIso,
    };
    await Promise.all([
      publishRealtime(`sos-event-${sos.id}`, "patient_location", rtPayload, { private: true }),
      publishRealtime(`sos-track-${sos.id}`, "patient_location", rtPayload, { private: false }),
    ]);

    return Response.json({ sosEvent: updated });
  }

  if (action === "acknowledge" || action === "dispatch") {
    const nextStatus = action === "acknowledge" ? "acknowledged" : "dispatching";
    const now = new Date();
    let updated = {
      ...sos,
      status: nextStatus,
      ...(nextStatus === "acknowledged" ? { acknowledgedAt: now.toISOString() } : {}),
      updatedAt: now.toISOString(),
    };

    if (prisma && !String(sos.id).startsWith("SOS-LIVE-")) {
      try {
        updated = await prisma.sosEvent.update({
          where: { id: sos.id },
          data: {
            status: nextStatus,
            ...(nextStatus === "acknowledged" ? { acknowledgedAt: now } : {}),
          },
        });
      } catch {
        // Use memory update
      }
    }
    saveMemorySosEvent({ ...updated, updatedAt: now.toISOString() });

    await Promise.all([
      publishRealtime(`sos-event-${sos.id}`, "updated", { eventId: sos.id, status: nextStatus, updatedAt: now.toISOString() }),
      publishRealtime(`sos-track-${sos.id}`, "updated", { eventId: sos.id, status: nextStatus, updatedAt: now.toISOString() }, { private: false }),
    ]);

    return Response.json({ sosEvent: updated });
  }

  if (action === "resolve" || action === "cancel") {
    const nextStatus = action === "resolve" ? "resolved" : "cancelled";
    const now = new Date();
    let updated = {
      ...sos,
      status: nextStatus,
      resolvedAt: now.toISOString(),
      trackingRevokedAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };

    if (prisma && userId && !String(sos.id).startsWith("SOS-LIVE-")) {
      try {
        updated = await prisma.sosEvent.update({
          where: { id: sos.id },
          data: {
            status: nextStatus,
            resolvedAt: now,
            trackingRevokedAt: now,
          },
        });
        await writeAuditLog(prisma, {
          entityType: "sos_event",
          entityId: sos.id,
          actorId: userId,
          action: `sos_${nextStatus}`,
          details: {},
        });
      } catch {
        // Use memory fallback
      }
    }

    saveMemorySosEvent({ ...updated, updatedAt: now.toISOString() });

    await Promise.all([
      publishRealtime(`sos-event-${sos.id}`, "updated", {
        sosId: sos.id,
        eventId: sos.id,
        status: nextStatus,
        resolvedAt: now.toISOString(),
        updatedAt: now.toISOString(),
      }),
      publishRealtime(`sos-track-${sos.id}`, "updated", {
        eventId: sos.id,
        status: nextStatus,
        updatedAt: now.toISOString(),
      }, { private: false }),
    ]);

    if (action === "resolve" && prisma && userId) {
      try {
        const [contacts, emergencyProfile] = await Promise.all([
          prisma.emergencyContact.findMany({
            where: { userId, optInStatus: "opted_in" },
          }),
          prisma.emergencyProfile.findUnique({ where: { userId } }),
        ]);
        const name = emergencyProfile?.fullName || context.profile?.displayName || "Swasth Saathi User";
        const prefix = sos.isDrill ? "TEST ALERT ALL-CLEAR: " : "ALL-CLEAR: ";
        for (const contact of contacts) {
          await sendWhatsAppMessage({
            to: contact.whatsappPhone,
            body: `${prefix}${name} marked themselves safe. Tracking link is now closed.`,
            messageType: "sos_all_clear",
            prisma,
          });
        }
      } catch {
        // Ignore non-fatal notification error
      }
    }
    return Response.json({ sosEvent: updated });
  }

  if (action === "revoke-tracking") {
    const now = new Date();
    let updated = { ...sos, trackingRevokedAt: now.toISOString() };
    if (prisma && userId && !String(sos.id).startsWith("SOS-LIVE-")) {
      updated = await prisma.sosEvent.update({
        where: { id: sos.id },
        data: { trackingRevokedAt: now },
      });
      await writeAuditLog(prisma, {
        entityType: "sos_event",
        entityId: sos.id,
        actorId: userId,
        action: "tracking_revoked",
        details: {},
      });
    }
    saveMemorySosEvent({ ...updated, updatedAt: now.toISOString() });
    return Response.json({ sosEvent: updated });
  }

  if (action === "pre-alert") {
    if (!context || !userId) {
      return Response.json({ error: "Sign in to pre-alert a hospital." }, { status: 401 });
    }
    const hospitalId = String(body.hospitalId || "");
    let hospital = null;
    if (prisma) {
      hospital = await prisma.hospital.findUnique({
        where: { id: hospitalId },
        select: { id: true, name: true },
      }).catch(() => null);
    }
    if (!hospital) {
      const live = await getLiveHospitals();
      hospital = live.hospitals.find((item) => item.id === hospitalId) || null;
    }
    if (!hospital && typeof body.hospitalName === "string" && body.hospitalName.trim()) {
      hospital = { id: hospitalId || "osm-hospital", name: body.hospitalName.trim().slice(0, 140) };
    }
    if (!hospital) return Response.json({ error: "Hospital not found." }, { status: 404 });

    let updatedSos = sos;
    if (prisma && !String(sos.id).startsWith("SOS-LIVE-") && !String(hospital.id).startsWith("osm-")) {
      updatedSos = await prisma.sosEvent.update({
        where: { id: sos.id },
        data: { hospitalId: hospital.id },
      }).catch(() => sos);
    }

    const notification = await notifySosHospitalPreAlertTelegram({
      sosEvent: updatedSos,
      hospitalName: hospital.name,
      hospitalId: hospital.id,
      bedType: sos.neededBedType || "ICU",
      prisma,
    });
    if (prisma) {
      await writeAuditLog(prisma, {
        entityType: "sos_event",
        entityId: sos.id,
        actorId: userId,
        action: "hospital_prealerted",
        details: { hospitalId: hospital.id, provider: "telegram", sent: notification.ok },
      }).catch(() => {});
    }
    if (!notification.ok) {
      const status = notification.configured ? 502 : 503;
      return Response.json({
        error: notification.configured
          ? "Telegram pre-alert could not be delivered."
          : "Telegram bot is not configured. Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID.",
        preAlerted: false,
        provider: "telegram",
      }, { status });
    }
    return Response.json({ preAlerted: true, telegramSent: true, hospitalName: hospital.name, provider: "telegram" });
  }

  return Response.json({ error: "Unsupported SOS action." }, { status: 400 });
}
