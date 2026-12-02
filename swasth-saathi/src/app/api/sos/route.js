import { getPrisma } from "../../../lib/prisma";
import { getAuthenticatedUser, getSupabaseAdmin } from "../../../lib/supabase/server";
import { writeAuditLog } from "../../../lib/audit";
import { sendWhatsAppMessage } from "../../../lib/whatsapp/provider";
import { getPublicBaseUrl } from "../../../lib/url";
import * as telegramService from "../../../lib/telegram";
import { computeBestHospitalRoutes, geocodeLandmark } from "../../../lib/sos-routing";
import { warnThrottled } from "../../../lib/logger";
import {
  createTrackingTokenPair,
  getMemoryResponderLocation,
  saveMemorySosEvent,
} from "../../../lib/sos-live-store";

export const dynamic = "force-dynamic";

const sosRateLimits = new Map();

function getSosDedupeStore() {
  if (!globalThis.__swasthSosDedupe) {
    globalThis.__swasthSosDedupe = new Map();
  }
  return globalThis.__swasthSosDedupe;
}

function pruneSosDedupe(store, now = Date.now()) {
  for (const [key, entry] of store.entries()) {
    if (!entry || entry.expiresAt <= now) {
      store.delete(key);
    }
  }
}

function buildCompactRouteSummary(routingResult) {
  if (!routingResult?.bestHospital) return null;
  const best = routingResult.bestHospital;
  return {
    bestHospitalId: best.id,
    bestHospitalName: best.name,
    bestHospitalLat: best.lat,
    bestHospitalLng: best.lng,
    etaMinutes: best.etaMinutes ?? null,
    distanceKm: best.distanceKm ?? null,
    bedCount: best.bedCount ?? null,
    bedFresh: Boolean(best.bedFresh),
    freshnessLabel: best.freshnessLabel || null,
    congestionLevel: best.congestionLevel || "unknown",
    trafficDelayMinutes: best.trafficDelayMinutes ?? null,
    label: best.label,
    whyThisHospital: best.whyThisHospital || [],
    provider: routingResult.provider,
    providerLabel: routingResult.providerLabel,
    liveTraffic: Boolean(routingResult.liveTraffic),
    trafficLabel: routingResult.trafficLabel || "No live traffic data",
    isSeedFallback: Boolean(best.isSeedFallback),
    alternatives: (routingResult.alternatives || []).slice(0, 3).map((alt) => ({
      index: alt.index,
      distanceKm: alt.distanceKm,
      etaMinutes: alt.etaMinutes,
      trafficDelayMinutes: alt.trafficDelayMinutes,
      congestionLevel: alt.congestionLevel,
      coordinates: alt.coordinates,
    })),
    updatedAt: new Date().toISOString(),
  };
}

export async function GET(request) {
  const supabase = getSupabaseAdmin();
  const prisma = getPrisma();
  const url = new URL(request.url);
  const eventId = url.searchParams.get("eventId");

  if (!supabase || !prisma) {
    return Response.json({
      events: [],
      responderLocation: eventId ? getMemoryResponderLocation(eventId) : null,
      mode: "live-snapshot",
    });
  }
  const user = await getAuthenticatedUser(request, supabase);
  if (!user) return Response.json({ error: "Sign in to view SOS events." }, { status: 401 });
  try {
    const events = await prisma.sosEvent.findMany({
      where: { userId: user.id },
      include: {
        responderLocations: {
          orderBy: { updatedAt: "desc" },
          take: 1,
        },
      },
      orderBy: { createdAt: "desc" },
      take: 10,
    });
    return Response.json({
      events: events.map((ev) => ({
        ...ev,
        responderLocation: ev.responderLocations?.[0] || getMemoryResponderLocation(ev.id) || null,
      })),
    });
  } catch {
    return Response.json({ events: [], mode: "live-snapshot" });
  }
}

export async function POST(request) {
  const body = await request.json().catch(() => ({}));
  const locationShared = body.shareLocation === true;
  const rawLat = locationShared && body.latitude != null ? Number(body.latitude) : null;
  const rawLng = locationShared && body.longitude != null ? Number(body.longitude) : null;
  let lat = Number.isFinite(rawLat) && rawLat >= -90 && rawLat <= 90 ? rawLat : null;
  let lng = Number.isFinite(rawLng) && rawLng >= -180 && rawLng <= 180 ? rawLng : null;
  const rawAccuracy = locationShared && body.locationAccuracy != null ? Number(body.locationAccuracy) : null;
  let locationAccuracy = Number.isFinite(rawAccuracy) && rawAccuracy >= 0 ? rawAccuracy : null;
  const addressText = locationShared && typeof body.addressText === "string"
    ? body.addressText.trim().slice(0, 300)
    : "";
  const neededBedType = ["ICU", "Oxygen", "Ventilator", "Pediatric", "General"].includes(body.neededBedType)
    ? body.neededBedType
    : "ICU";
  const isDrill = Boolean(body.isDrill);

  let geocodedFromLandmark = false;
  if (locationShared && (lat == null || lng == null) && addressText) {
    const geocoded = await geocodeLandmark(addressText);
    if (geocoded && Number.isFinite(geocoded.lat) && Number.isFinite(geocoded.lng)) {
      lat = Number(geocoded.lat.toFixed(6));
      lng = Number(geocoded.lng.toFixed(6));
      locationAccuracy = locationAccuracy ?? 250;
      geocodedFromLandmark = true;
    }
  }

  const locationUpdatedAt = locationShared && lat != null && lng != null
    ? new Date()
    : null;

  const rawIdempotency = String(
    body.idempotencyKey || body.clientRequestId || request.headers.get("x-idempotency-key") || "",
  ).trim();
  const idempotencyKey = /^[a-zA-Z0-9._-]{4,80}$/.test(rawIdempotency) ? rawIdempotency : "";

  const prisma = getPrisma();
  const supabase = getSupabaseAdmin();
  let user = null;
  if (supabase) {
    user = await getAuthenticatedUser(request, supabase);
  }

  const rateKey = user?.id || request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "guest";
  const now = Date.now();

  // Duplicate SOS prevention for rapid double clicks / retries
  const dedupeStore = getSosDedupeStore();
  pruneSosDedupe(dedupeStore, now);
  const requestDedupeKey = idempotencyKey
    ? `req:${rateKey}:${idempotencyKey}`
    : `burst:${rateKey}:${neededBedType}:${isDrill}:${locationShared ? `${lat},${lng},${addressText}` : "noloc"}`;
  const existing = dedupeStore.get(requestDedupeKey);
  if (existing && existing.expiresAt > now) {
    return Response.json({ ...existing.payload, deduplicated: true }, { status: 200 });
  }

  const bucket = sosRateLimits.get(rateKey);
  if (!isDrill && bucket && bucket.resetAt > now && bucket.count >= 5) {
    return Response.json({ error: "SOS rate limit reached. Call 108 or 112 immediately for emergencies." }, { status: 429 });
  }
  sosRateLimits.set(
    rateKey,
    bucket && bucket.resetAt > now ? { count: bucket.count + 1, resetAt: bucket.resetAt } : { count: 1, resetAt: now + 10 * 60_000 },
  );

  const routingResult = await computeBestHospitalRoutes({ lat, lng, neededBedType, maxCandidates: 5 });
  const rankedHospitals = (routingResult.rankedHospitals || []).map((h) => ({
    ...h,
    distance: h.distanceKm ?? h.straightDistanceKm ?? h.distance ?? null,
    neededBedAvailable: h.bedCount ?? 0,
  }));
  const routeSummary = buildCompactRouteSummary(routingResult);
  const origin = getPublicBaseUrl(request);
  const { token: trackingToken, tokenHash: trackingTokenHash, expiresAt: trackingExpiresAt } = createTrackingTokenPair();
  const trackingUrl = `${origin}/track/${trackingToken}`;

  if (prisma && user) {
    try {
      const [profile, emergencyProfile, contacts] = await Promise.all([
        prisma.profile.upsert({
          where: { userId: user.id },
          create: { userId: user.id, displayName: user.user_metadata?.display_name || "" },
          update: {},
        }),
        prisma.emergencyProfile.findUnique({ where: { userId: user.id } }),
        prisma.emergencyContact.findMany({ where: { userId: user.id, optInStatus: "opted_in" } }),
      ]);

      const bestDbHospital = rankedHospitals.find((h) => !h.isSeedFallback && h.source === "database");

      const sosEvent = await prisma.sosEvent.create({
        data: {
          userId: user.id,
          status: "sent",
          isDrill,
          latitude: lat,
          longitude: lng,
          locationAccuracy,
          locationUpdatedAt,
          addressText: addressText || null,
          neededBedType,
          hospitalId: bestDbHospital?.id || null,
          routeSummary,
          trackingTokenHash,
          trackingExpiresAt,
        },
      });

      await writeAuditLog(prisma, {
        entityType: "sos_event",
        entityId: sosEvent.id,
        actorId: user.id,
        action: isDrill ? "sos_drill_triggered" : "sos_triggered",
        details: {
          neededBedType,
          optedInContacts: contacts.length,
          locationShared,
          geocodedFromLandmark,
          provider: routingResult.provider,
        },
      });

      const personName = emergencyProfile?.fullName || profile.displayName || "Swasth Saathi User";
      const mapsLink = lat != null && lng != null
        ? `https://www.google.com/maps?q=${lat},${lng}`
        : (addressText || "Location not shared");
      const prefix = isDrill ? "TEST ALERT (DRILL): " : "EMERGENCY SOS ALERT: ";
      const alertText = `${prefix}${personName} needs urgent help (${neededBedType} bed). Location: ${mapsLink}. Live tracking (expires in 2h): ${trackingUrl}. Reply SEEN or OK to acknowledge.`;

      let notified = 0;
      for (const contact of contacts) {
        const res = await sendWhatsAppMessage({
          to: contact.whatsappPhone,
          body: alertText,
          messageType: "sos_alert",
          prisma,
        });
        if (res.ok) notified += 1;
      }

      if (notified > 0) {
        await prisma.sosEvent.update({ where: { id: sosEvent.id }, data: { status: "delivered" } });
        sosEvent.status = "delivered";
      }

      let telegramNotification;
      try {
        telegramNotification = await telegramService.notifySosAlertTelegram({
          sosEvent,
          locationShared,
          trackingUrl,
          prisma,
          dedupeKey: `sos:${sosEvent.id}`,
        });
      } catch (telegramError) {
        warnThrottled("sos-tg-skip", 300_000, "Telegram SOS alert skipped:", telegramError?.name || "error");
        telegramNotification = { ok: false, status: "failed" };
      }

      if (telegramNotification?.messageId || telegramNotification?.chatId) {
        await prisma.sosEvent.update({
          where: { id: sosEvent.id },
          data: {
            telegramMessageId: telegramNotification.messageId ? String(telegramNotification.messageId) : null,
            telegramChatId: telegramNotification.chatId ? String(telegramNotification.chatId) : null,
          },
        }).catch(() => {});
      }

      if (
        telegramNotification?.ok &&
        routingResult.bestHospital &&
        typeof telegramService.notifySosRouteFollowUpTelegram === "function"
      ) {
        await telegramService.notifySosRouteFollowUpTelegram({
          sosEvent,
          bestHospital: routingResult.bestHospital,
          trackingUrl,
          messageId: telegramNotification.messageId || null,
          chatId: telegramNotification.chatId || null,
          prisma,
        }).catch(() => {});
      }

      saveMemorySosEvent(
        {
          id: sosEvent.id,
          userId: user.id,
          firstName: personName.split(/\s+/)[0] || "Patient",
          status: sosEvent.status,
          isDrill: sosEvent.isDrill,
          latitude: sosEvent.latitude,
          longitude: sosEvent.longitude,
          locationAccuracy: sosEvent.locationAccuracy,
          locationUpdatedAt: sosEvent.locationUpdatedAt?.toISOString() || null,
          addressText: sosEvent.addressText,
          neededBedType: sosEvent.neededBedType,
          hospitalName: routingResult.bestHospital?.name || null,
          routeSummary,
          trackingExpiresAt: trackingExpiresAt.toISOString(),
          createdAt: sosEvent.createdAt.toISOString(),
        },
        {
          trackingTokenHash,
          trackingUrl,
          telegramMessageId: telegramNotification?.messageId || null,
          telegramChatId: telegramNotification?.chatId || null,
        },
      );

      const payload = {
        sosEvent: {
          id: sosEvent.id,
          status: sosEvent.status,
          isDrill: sosEvent.isDrill,
          latitude: sosEvent.latitude,
          longitude: sosEvent.longitude,
          locationAccuracy: sosEvent.locationAccuracy,
          locationUpdatedAt: sosEvent.locationUpdatedAt?.toISOString() || null,
          geocodedFromLandmark,
          addressText: sosEvent.addressText,
          neededBedType: sosEvent.neededBedType,
          trackingExpiresAt: trackingExpiresAt.toISOString(),
          createdAt: sosEvent.createdAt.toISOString(),
        },
        contactsNotified: notified,
        optedInCount: contacts.length,
        trackingUrl,
        trackingToken,
        hospitals: rankedHospitals,
        routing: {
          provider: routingResult.provider,
          providerLabel: routingResult.providerLabel,
          liveTraffic: Boolean(routingResult.liveTraffic),
          trafficLabel: routingResult.trafficLabel,
          alternatives: routingResult.alternatives || [],
          bestHospital: routingResult.bestHospital || null,
        },
        telegram: {
          sent: Boolean(telegramNotification?.ok),
          status: telegramNotification?.status || "failed",
        },
      };
      dedupeStore.set(requestDedupeKey, {
        payload,
        expiresAt: now + (idempotencyKey ? 45_000 : 10_000),
      });
      return Response.json(payload, { status: 201 });
    } catch (dbErr) {
      warnThrottled("sos-prisma-fallback", 300_000, "Prisma SOS persistence unavailable, falling back:", dbErr?.name || "db error");
    }
  }

  // Fallback for unauthenticated emergency triggers or Supabase REST when direct Postgres is unavailable
  const fallbackSosEvent = {
    id: `SOS-LIVE-${Date.now()}`,
    firstName: user?.user_metadata?.display_name?.split(/\s+/)?.[0] || "Patient",
    status: "sent",
    isDrill,
    latitude: lat,
    longitude: lng,
    locationAccuracy,
    locationUpdatedAt: locationUpdatedAt ? locationUpdatedAt.toISOString() : null,
    geocodedFromLandmark,
    addressText,
    neededBedType,
    hospitalName: routingResult.bestHospital?.name || null,
    routeSummary,
    trackingExpiresAt: trackingExpiresAt.toISOString(),
    createdAt: new Date().toISOString(),
  };

  if (supabase && user) {
    try {
      const { data: inserted, error: insertError } = await supabase
        .from("sos_events")
        .insert({
          user_id: user.id,
          status: "sent",
          is_drill: isDrill,
          latitude: lat,
          longitude: lng,
          address_text: addressText || null,
          needed_bed_type: neededBedType,
          tracking_token_hash: trackingTokenHash,
          tracking_expires_at: trackingExpiresAt.toISOString(),
        })
        .select("id, created_at, status")
        .maybeSingle();
      if (!insertError && inserted?.id) {
        fallbackSosEvent.id = inserted.id;
        if (inserted.created_at) fallbackSosEvent.createdAt = inserted.created_at;
        if (inserted.status) fallbackSosEvent.status = inserted.status;
      } else if (insertError) {
        warnThrottled("sos-supa-fallback", 300_000, "Fallback SOS persistence skipped:", insertError.code || "database error");
      }
    } catch (error) {
      warnThrottled("sos-supa-err", 300_000, "Fallback SOS persistence error:", error?.name || "database error");
    }
  }

  let telegramNotification;
  try {
    telegramNotification = await telegramService.notifySosAlertTelegram({
      sosEvent: fallbackSosEvent,
      locationShared,
      trackingUrl,
      prisma: null,
      dedupeKey: `sos:${fallbackSosEvent.id}`,
    });
  } catch (telegramError) {
    warnThrottled("sos-tg-skip", 300_000, "Telegram SOS alert skipped:", telegramError?.name || "error");
    telegramNotification = { ok: false, status: "failed" };
  }

  if (
    telegramNotification?.ok &&
    routingResult.bestHospital &&
    typeof telegramService.notifySosRouteFollowUpTelegram === "function"
  ) {
    await telegramService.notifySosRouteFollowUpTelegram({
      sosEvent: fallbackSosEvent,
      bestHospital: routingResult.bestHospital,
      trackingUrl,
      messageId: telegramNotification.messageId || null,
      chatId: telegramNotification.chatId || null,
      prisma: null,
    }).catch(() => {});
  }

  saveMemorySosEvent(fallbackSosEvent, {
    trackingTokenHash,
    trackingUrl,
    telegramMessageId: telegramNotification?.messageId || null,
    telegramChatId: telegramNotification?.chatId || null,
  });

  const fallbackPayload = {
    sosEvent: fallbackSosEvent,
    contactsNotified: 0,
    trackingUrl,
    trackingToken,
    hospitals: rankedHospitals,
    routing: {
      provider: routingResult.provider,
      providerLabel: routingResult.providerLabel,
      liveTraffic: Boolean(routingResult.liveTraffic),
      trafficLabel: routingResult.trafficLabel,
      alternatives: routingResult.alternatives || [],
      bestHospital: routingResult.bestHospital || null,
    },
    telegram: {
      sent: Boolean(telegramNotification?.ok),
      status: telegramNotification?.status || "failed",
    },
    message: isDrill
      ? "TEST ALERT drill triggered with nearest hospital bed ranking."
      : "SOS alert triggered with nearest hospital bed ranking. Call 108 or 112 immediately for emergencies.",
  };

  dedupeStore.set(requestDedupeKey, {
    payload: fallbackPayload,
    expiresAt: now + (idempotencyKey ? 45_000 : 10_000),
  });

  return Response.json(fallbackPayload, { status: 201 });
}
