import { createHash } from "node:crypto";
import { getPrisma } from "../../../../lib/prisma";
import { getAuthenticatedUser, getSupabaseAdmin } from "../../../../lib/supabase/server";
import { getConfiguredRoutingProviders, haversineDistanceKm } from "../../../../lib/sos-scoring";
import { syncTelegramUpdatesIfNoWebhook } from "../../../../lib/telegram-poller";
import {
  getLatestMemorySosEvent,
  getMemoryResponderLocation,
  getMemorySosEventById,
  getMemorySosEventByToken,
} from "../../../../lib/sos-live-store";

export const dynamic = "force-dynamic";

function mapSupabaseSosRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    status: row.status || "sent",
    isDrill: Boolean(row.is_drill),
    latitude: row.latitude ?? null,
    longitude: row.longitude ?? null,
    locationAccuracy: row.location_accuracy ?? null,
    locationUpdatedAt: row.location_updated_at || null,
    neededBedType: row.needed_bed_type || "ICU",
    hospitalId: row.hospital_id || null,
    routeSummary: row.route_summary || null,
    updatedAt: row.updated_at || row.created_at || new Date().toISOString(),
    createdAt: row.created_at || new Date().toISOString(),
  };
}

function mapSupabaseResponderRow(row) {
  if (!row) return null;
  return {
    latitude: row.latitude ?? null,
    longitude: row.longitude ?? null,
    responderLabel: row.responder_label || "Responder",
    isLive: Boolean(row.is_live),
    updatedAt: row.updated_at || row.created_at || null,
  };
}

function formatEventMonitorPayload(sos, responderLoc = null) {
  if (!sos) return null;
  const routeSummary = sos.routeSummary || null;
  const patientLat = sos.latitude ?? null;
  const patientLng = sos.longitude ?? null;
  const responderLat = responderLoc?.latitude ?? null;
  const responderLng = responderLoc?.longitude ?? null;

  const responderDistanceKm =
    patientLat != null && patientLng != null && responderLat != null && responderLng != null
      ? Number(
          haversineDistanceKm(Number(responderLat), Number(responderLng), Number(patientLat), Number(patientLng)).toFixed(1),
        )
      : null;

  return {
    eventId: sos.id,
    status: sos.status || "sent",
    isDrill: Boolean(sos.isDrill),
    neededBedType: sos.neededBedType || "ICU",
    hospitalName: sos.hospital?.name || sos.hospitalName || routeSummary?.bestHospitalName || null,
    etaMinutes: routeSummary?.etaMinutes ?? null,
    distanceKm: routeSummary?.distanceKm ?? null,
    routeProvider: routeSummary?.provider || null,
    routeProviderLabel: routeSummary?.providerLabel || null,
    routeLiveTraffic: routeSummary?.liveTraffic ?? null,
    routeTrafficLabel: routeSummary?.trafficLabel || null,
    patientCoordinates: patientLat != null && patientLng != null
      ? {
          lat: Number(patientLat),
          lng: Number(patientLng),
          accuracy: sos.locationAccuracy ?? null,
        }
      : null,
    patientLocationUpdatedAt: sos.locationUpdatedAt instanceof Date
      ? sos.locationUpdatedAt.toISOString()
      : sos.locationUpdatedAt || null,
    responderCoordinates: responderLat != null && responderLng != null
      ? {
          lat: Number(responderLat),
          lng: Number(responderLng),
          label: responderLoc?.responderLabel || "Responder",
          isLive: Boolean(responderLoc?.isLive),
          distanceKm: responderDistanceKm,
        }
      : null,
    responderLocationUpdatedAt: responderLoc?.updatedAt instanceof Date
      ? responderLoc.updatedAt.toISOString()
      : responderLoc?.updatedAt || null,
    updatedAt: sos.updatedAt instanceof Date
      ? sos.updatedAt.toISOString()
      : sos.updatedAt || sos.createdAt || new Date().toISOString(),
  };
}

const SOS_EVENT_SELECT =
  "id, status, is_drill, latitude, longitude, location_accuracy, location_updated_at, needed_bed_type, hospital_id, route_summary, updated_at, created_at";
const RESPONDER_SELECT =
  "id, event_id, responder_label, latitude, longitude, accuracy, is_live, updated_at, created_at";

async function pollSupabaseTables(supabase, { token, eventId, userId }) {
  if (!supabase || typeof supabase.from !== "function") {
    return { sos: null, responderLoc: null, polled: false };
  }
  try {
    let eventRow = null;
    if (token) {
      const tokenHash = createHash("sha256").update(token).digest("hex");
      const { data } = await supabase
        .from("sos_events")
        .select(SOS_EVENT_SELECT)
        .eq("tracking_token_hash", tokenHash)
        .maybeSingle();
      eventRow = data || null;
    } else if (eventId && !eventId.startsWith("SOS-LIVE-")) {
      const { data } = await supabase
        .from("sos_events")
        .select(SOS_EVENT_SELECT)
        .eq("id", eventId)
        .maybeSingle();
      eventRow = data || null;
    } else {
      let query = supabase
        .from("sos_events")
        .select(SOS_EVENT_SELECT)
        .order("created_at", { ascending: false })
        .limit(1);
      if (userId) {
        query = query.eq("user_id", userId);
      } else {
        query = query.neq("status", "resolved");
      }
      const { data } = await query;
      eventRow = Array.isArray(data) ? data[0] || null : null;
      if (!eventRow && !userId) {
        const latest = await supabase
          .from("sos_events")
          .select(SOS_EVENT_SELECT)
          .order("created_at", { ascending: false })
          .limit(1);
        eventRow = Array.isArray(latest?.data) ? latest.data[0] || null : null;
      }
    }

    if (!eventRow) {
      return { sos: null, responderLoc: null, polled: true };
    }

    let responderRow = null;
    const { data: responderData } = await supabase
      .from("sos_responder_locations")
      .select(RESPONDER_SELECT)
      .eq("event_id", eventRow.id)
      .order("updated_at", { ascending: false })
      .limit(1);
    responderRow = Array.isArray(responderData) ? responderData[0] || null : null;

    return {
      sos: mapSupabaseSosRow(eventRow),
      responderLoc: mapSupabaseResponderRow(responderRow),
      polled: true,
    };
  } catch {
    return { sos: null, responderLoc: null, polled: false };
  }
}

export async function GET(request) {
  const url = new URL(request.url);
  const token = (url.searchParams.get("token") || "").trim();
  const eventId = (url.searchParams.get("eventId") || "").trim();

  const routingConfig = getConfiguredRoutingProviders();
  const prisma = getPrisma();
  const supabase = getSupabaseAdmin();

  await syncTelegramUpdatesIfNoWebhook({ prisma, supabase }).catch(() => {});

  let sos = null;
  let responderLoc = null;
  let dataSource = "memory-fallback";
  let authUserId = null;

  if (supabase) {
    try {
      const user = await getAuthenticatedUser(request, supabase);
      authUserId = user?.id || null;
    } catch {
      authUserId = null;
    }
    const sbPoll = await pollSupabaseTables(supabase, { token, eventId, userId: authUserId });
    if (sbPoll.sos) {
      sos = sbPoll.sos;
      responderLoc = sbPoll.responderLoc;
      dataSource = "supabase-tables";
    }
  }

  if (!sos && token && prisma) {
    try {
      const tokenHash = createHash("sha256").update(token).digest("hex");
      sos = await prisma.sosEvent.findUnique({
        where: { trackingTokenHash: tokenHash },
        include: {
          hospital: { select: { name: true } },
          responderLocations: { orderBy: { updatedAt: "desc" }, take: 1 },
        },
      });
      if (sos) dataSource = "prisma";
      if (sos?.responderLocations?.[0]) {
        const r = sos.responderLocations[0];
        responderLoc = {
          latitude: r.latitude,
          longitude: r.longitude,
          responderLabel: r.responderLabel,
          isLive: r.isLive,
          updatedAt: r.updatedAt.toISOString(),
        };
      }
    } catch {
      sos = null;
    }
  }

  if (!sos && token) {
    sos = getMemorySosEventByToken(token);
  }

  if (!sos && eventId) {
    if (prisma && !eventId.startsWith("SOS-LIVE-")) {
      try {
        sos = await prisma.sosEvent.findUnique({
          where: { id: eventId },
          include: {
            hospital: { select: { name: true } },
            responderLocations: { orderBy: { updatedAt: "desc" }, take: 1 },
          },
        });
        if (sos) dataSource = "prisma";
        if (sos?.responderLocations?.[0]) {
          const r = sos.responderLocations[0];
          responderLoc = {
            latitude: r.latitude,
            longitude: r.longitude,
            responderLabel: r.responderLabel,
            isLive: r.isLive,
            updatedAt: r.updatedAt.toISOString(),
          };
        }
      } catch {
        sos = null;
      }
    }
    if (!sos) {
      sos = getMemorySosEventById(eventId);
    }
  }

  if (!sos && !token && !eventId) {
    if (prisma && authUserId) {
      try {
        sos = await prisma.sosEvent.findFirst({
          where: { userId: authUserId },
          include: {
            hospital: { select: { name: true } },
            responderLocations: { orderBy: { updatedAt: "desc" }, take: 1 },
          },
          orderBy: { createdAt: "desc" },
        });
        if (sos) dataSource = "prisma";
        if (sos?.responderLocations?.[0]) {
          const r = sos.responderLocations[0];
          responderLoc = {
            latitude: r.latitude,
            longitude: r.longitude,
            responderLabel: r.responderLabel,
            isLive: r.isLive,
            updatedAt: r.updatedAt.toISOString(),
          };
        }
      } catch {
        // Fallback to memory store
      }
    }
    if (!sos) {
      sos = getLatestMemorySosEvent();
    }
  }

  // Merge latest in-memory updates (status / coordinates) if present
  if (sos) {
    const mem = getMemorySosEventById(sos.id);
    if (mem) {
      sos = { ...sos, ...mem };
    }
    if (!responderLoc) {
      responderLoc = getMemoryResponderLocation(sos.id);
    }
  }

  const activeEvent = formatEventMonitorPayload(sos, responderLoc);
  const effectiveProvider = activeEvent?.routeProvider || routingConfig.activeProvider;
  const effectiveProviderLabel = activeEvent?.routeProviderLabel || routingConfig.activeLabel;
  const effectiveLiveTraffic = activeEvent?.routeLiveTraffic != null
    ? Boolean(activeEvent.routeLiveTraffic)
    : Boolean(routingConfig.liveTrafficSupported);

  return Response.json(
    {
      routing: {
        activeProvider: effectiveProvider,
        activeProviderLabel: effectiveProviderLabel,
        liveTrafficEnabled: effectiveLiveTraffic,
        trafficLabel: effectiveLiveTraffic ? "Live traffic data enabled" : "No live traffic data",
        configuredProvider: routingConfig.activeProvider,
        configuredProviderLabel: routingConfig.activeLabel,
        configuredLiveTrafficEnabled: Boolean(routingConfig.liveTrafficSupported),
        providers: routingConfig.providers,
      },
      polledTables: ["sos_events", "sos_responder_locations"],
      dataSource,
      activeEvent,
      checkedAt: new Date().toISOString(),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
