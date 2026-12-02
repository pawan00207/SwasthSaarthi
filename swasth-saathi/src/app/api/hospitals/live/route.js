import { timingSafeEqual } from "node:crypto";
import { getPrisma } from "../../../../lib/prisma";
import { getAuthenticatedUser, getSupabaseAdmin } from "../../../../lib/supabase/server";
import { publishRealtime } from "../../../../lib/realtime-server";
import {
  getLiveHospitals,
  updateSessionHospitalOverlay,
} from "../../../../lib/hospital-inventory";
import { buildDashboardBedSummary } from "../../../../lib/hospital-bed-service";
import { fetchOverpassHospitals } from "../../../../lib/sos-routing";
import { haversineDistanceKm } from "../../../../lib/sos-scoring";

export const dynamic = "force-dynamic";

function safeCompareSecret(provided, expected) {
  if (!provided || !expected) return false;
  const a = Buffer.from(String(provided), "utf8");
  const b = Buffer.from(String(expected), "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

async function authorizeHospitalTelemetry(request) {
  const configuredKey = (process.env.HOSPITAL_BED_API_KEY || "").trim();
  const headerKey = (request.headers.get("x-api-key") || "").trim();
  const authHeader = (request.headers.get("authorization") || "").trim();
  const bearerToken = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";

  if (configuredKey && (safeCompareSecret(headerKey, configuredKey) || safeCompareSecret(bearerToken, configuredKey))) {
    return { ok: true, actor: "hms-api-key", userId: null };
  }

  const supabase = getSupabaseAdmin();
  if (supabase && bearerToken) {
    const user = await getAuthenticatedUser(request, supabase);
    if (user) {
      const prisma = getPrisma();
      if (prisma) {
        const profile = await prisma.profile.findUnique({ where: { userId: user.id } }).catch(() => null);
        if (profile && ["hospital_admin", "admin", "super_admin", "emergency_admin"].includes(String(profile.role || "").toLowerCase())) {
          return { ok: true, actor: `staff:${profile.role}`, userId: user.id, hospitalId: profile.hospitalId };
        }
      }
    }
  }

  return { ok: false };
}

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const city = (searchParams.get("city") || "").trim();
  const rawLat = searchParams.get("lat");
  const rawLng = searchParams.get("lng");
  const lat = rawLat != null && rawLat !== "" && Number.isFinite(Number(rawLat)) ? Number(rawLat) : null;
  const lng = rawLng != null && rawLng !== "" && Number.isFinite(Number(rawLng)) ? Number(rawLng) : null;

  const [inventory, osmHospitals] = await Promise.all([
    getLiveHospitals({ city, lat, lng }),
    lat != null && lng != null ? fetchOverpassHospitals(lat, lng, 12000).catch(() => []) : Promise.resolve([]),
  ]);

  const seenNames = new Set((inventory.hospitals || []).map((h) => h.name.toLowerCase()));
  const extraNearby = (osmHospitals || [])
    .filter((osm) => osm?.name && !seenNames.has(osm.name.toLowerCase()))
    .slice(0, 8)
    .map((osm) => ({
      ...osm,
      distance:
        lat != null && lng != null && osm.lat != null && osm.lng != null
          ? Number(haversineDistanceKm(lat, lng, Number(osm.lat), Number(osm.lng)).toFixed(1))
          : null,
      liveFeed: "openstreetmap-overpass",
    }));

  const summary = buildDashboardBedSummary(inventory.hospitals || []);

  return Response.json(
    {
      ...inventory,
      liveStreamTopic: "bed-inventory-live",
      streamUrl: "/api/realtime/stream?topics=bed-inventory-live",
      summary: {
        ...summary,
        nearbyOsmCount: extraNearby.length,
      },
      nearbyFacilities: extraNearby,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(request) {
  const auth = await authorizeHospitalTelemetry(request);
  if (!auth.ok) {
    return Response.json(
      { error: "Valid x-api-key (HOSPITAL_BED_API_KEY) or Hospital Admin authentication is required." },
      { status: 401 },
    );
  }

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return Response.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  const hospitalId = String(body.hospitalId || body.id || auth.hospitalId || "").trim();
  if (!hospitalId) {
    return Response.json({ error: "hospitalId is required." }, { status: 400 });
  }

  const patch = {};
  const countsMap = [
    { field: "icu", aliases: ["icu", "icuAvailable", "icu_available"], bedType: "ICU" },
    { field: "oxygen", aliases: ["oxygen", "oxygenAvailable", "oxygen_available"], bedType: "Oxygen" },
    { field: "ventilator", aliases: ["ventilator", "ventilatorAvailable", "ventilator_available"], bedType: "Ventilator" },
    { field: "pediatric", aliases: ["pediatric", "pediatricAvailable", "pediatric_available"], bedType: "Pediatric" },
    { field: "general", aliases: ["general", "generalAvailable", "general_available"], bedType: "General" },
  ];
  const persistedCounts = {};
  for (const { field, aliases, bedType } of countsMap) {
    const matchedKey = aliases.find((key) => body[key] !== undefined && body[key] !== null);
    if (matchedKey) {
      const n = Number(body[matchedKey]);
      if (!Number.isInteger(n) || n < 0) {
        return Response.json({ error: `${field} must be a non-negative integer.` }, { status: 400 });
      }
      patch[field] = n;
      persistedCounts[bedType] = n;
    }
  }
  if (typeof body.name === "string" && body.name.trim()) patch.name = body.name.trim().slice(0, 140);
  if (typeof body.city === "string" && body.city.trim()) patch.city = body.city.trim().slice(0, 80);
  if (typeof body.state === "string" && body.state.trim()) patch.state = body.state.trim().slice(0, 80);
  if (typeof body.address === "string" && body.address.trim()) patch.address = body.address.trim().slice(0, 200);
  if (Number.isFinite(Number(body.lat))) patch.lat = Number(body.lat);
  if (Number.isFinite(Number(body.lng))) patch.lng = Number(body.lng);
  if (Number.isFinite(Number(body.erWaitMinutes))) {
    patch.erWaitMinutes = Math.max(0, Math.round(Number(body.erWaitMinutes)));
  }

  const now = new Date();
  const updatedAt = now.toISOString();
  const prisma = getPrisma();
  const supabase = getSupabaseAdmin();
  let storageLayer = "live-hms-overlay";

  if (prisma && Object.keys(persistedCounts).length > 0) {
    try {
      const existingHospital = await prisma.hospital.findUnique({ where: { id: hospitalId } });
      if (existingHospital) {
        await prisma.$transaction(async (tx) => {
          for (const [bedType, available] of Object.entries(persistedCounts)) {
            const where = { hospitalId_bedType: { hospitalId, bedType } };
            const prev = await tx.bedInventory.findUnique({ where });
            await tx.bedInventory.upsert({
              where,
              create: { hospitalId, bedType, total: Math.max(prev?.total || 10, available), available },
              update: { total: Math.max(prev?.total || 10, available), available },
            });
          }
          await tx.hospital.update({ where: { id: hospitalId }, data: { staffUpdatedAt: now } });
        });
        storageLayer = "prisma-live";
      }
    } catch {
      // Keep Supabase/overlay path active
    }
  }

  if (storageLayer !== "prisma-live" && supabase && Object.keys(persistedCounts).length > 0) {
    try {
      for (const [bedType, available] of Object.entries(persistedCounts)) {
        const lowerRes = await supabase
          .from("bed_inventory")
          .upsert(
            {
              hospital_id: hospitalId,
              bed_type: bedType,
              total: Math.max(available, 10),
              available,
              updated_at: updatedAt,
            },
            { onConflict: "hospital_id,bed_type" },
          )
          .catch(() => ({ error: true }));
        if (lowerRes?.error) {
          await supabase
            .from("BedInventory")
            .upsert(
              {
                hospitalId,
                bedType,
                total: Math.max(available, 10),
                available,
                updatedAt,
              },
              { onConflict: "hospitalId,bedType" },
            )
            .catch(() => {});
        }
      }
      storageLayer = "supabase-live";
    } catch {
      // Fall through cleanly
    }
  }

  const overlay = updateSessionHospitalOverlay(hospitalId, patch);

  await publishRealtime(
    "bed-inventory-live",
    "telemetry_updated",
    {
      hospitalId,
      counts: persistedCounts,
      erWaitMinutes: patch.erWaitMinutes ?? null,
      updatedAt,
    },
    { private: false },
  );

  return Response.json({
    ok: true,
    hospitalId,
    updatedAt,
    storageLayer,
    actor: auth.actor,
    hospital: overlay,
  });
}
