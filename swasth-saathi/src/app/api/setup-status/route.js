import { getPrisma } from "../../../lib/prisma";
import { getActiveWhatsAppProviderName, isWhatsAppConfigured } from "../../../lib/whatsapp/provider";
import { isAbdmConfigured, testAbdmConnection } from "../../../lib/abdm/client";
import { getTelegramConfig, getTelegramWebhookInfo, isTelegramConfigured } from "../../../lib/telegram";
import { getConfiguredRoutingProviders } from "../../../lib/sos-scoring";
import { warnThrottled } from "../../../lib/logger";
import { getGeminiCandidateModels, getGeminiKeys } from "../../../lib/gemini-config";

export const dynamic = "force-dynamic";

const requestLimits = new Map();

function getSupabaseEnv() {
  return {
    url: process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || "",
    anonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY || "",
    serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || "",
  };
}

async function checkTelegramChat(chatId) {
  const { botToken } = getTelegramConfig();
  const response = await fetch(`https://api.telegram.org/bot${botToken}/getChat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId }),
    signal: AbortSignal.timeout(6500),
    cache: "no-store",
  });
  return response.ok && (await response.json()).ok === true;
}

const checks = [
  {
    name: "Supabase Auth / Storage",
    configured: () => {
      const { url, anonKey, serviceKey } = getSupabaseEnv();
      return Boolean(url && anonKey && serviceKey);
    },
    test: async () => {
      const { url, anonKey, serviceKey } = getSupabaseEnv();
      const authResponse = await fetch(`${url.replace(/\/$/, "")}/auth/v1/health`, {
        headers: { apikey: anonKey },
        cache: "no-store",
      });
      if (!authResponse.ok) return false;
      const storageResponse = await fetch(`${url.replace(/\/$/, "")}/storage/v1/bucket/medical-reports`, {
        headers: {
          apikey: serviceKey,
          Authorization: `Bearer ${serviceKey}`,
        },
        cache: "no-store",
      });
      return storageResponse.ok;
    },
  },
  {
    name: "ABDM Gateway (V3)",
    configured: () => isAbdmConfigured(),
    test: async () => testAbdmConnection(),
  },
  {
    name: "Saarthi Gemini AI",
    configured: () => getGeminiKeys().length > 0,
    test: async () => {
      const keys = getGeminiKeys();
      const models = getGeminiCandidateModels("gemini-3.1-flash-lite");
      let firstFailure = null;
      for (const apiKey of [...new Set(keys)]) {
        for (const model of models) {
          try {
            const response = await fetch(
              `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
              {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  "x-goog-api-key": apiKey,
                  "User-Agent": "aistudio-build",
                },
                body: JSON.stringify({
                  contents: [{ parts: [{ text: "OK" }] }],
                  generationConfig: { maxOutputTokens: 4 },
                }),
                signal: AbortSignal.timeout(9500),
                cache: "no-store",
              },
            );
            if (response.ok) return true;
            if (!firstFailure) firstFailure = `${model}:${response.status}`;
            warnThrottled(`setup-gemini:${model}:${response.status}`, 60_000, `Gemini health check ${model} HTTP ${response.status}`);
          } catch (err) {
            if (!firstFailure) firstFailure = `${model}:${err?.name || "err"}`;
            warnThrottled(`setup-gemini-err:${model}`, 60_000, `Gemini health check ${model} error:`, err?.name || "error");
          }
        }
      }
      return { ok: false, detail: firstFailure || "no-response" };
    },
  },
  {
    name: "Saarthi Groq Backup",
    configured: () => Boolean(process.env.GROQ_API_KEY?.trim()),
    test: async () => {
      const response = await fetch("https://api.groq.com/openai/v1/models", {
        headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY.trim()}` },
        cache: "no-store",
      });
      return response.ok;
    },
  },
  {
    name: "Prisma Postgres",
    configured: () => Boolean(process.env.DATABASE_URL),
    test: async () => {
      const prisma = getPrisma();
      if (!prisma) return false;
      const tables = await prisma.$queryRaw`SELECT to_regclass('"Profile"')::text AS profile_table`;
      return Boolean(tables[0]?.profile_table);
    },
  },
  {
    name: "Mapbox",
    configured: () => Boolean(process.env.MAPBOX_ACCESS_TOKEN),
    test: async () => {
      const response = await fetch(
        `https://api.mapbox.com/styles/v1/mapbox/streets-v11?access_token=${encodeURIComponent(process.env.MAPBOX_ACCESS_TOKEN)}`,
        { cache: "no-store" },
      );
      return response.ok;
    },
  },
  {
    name: "TomTom Traffic",
    configured: () => Boolean(process.env.TOMTOM_API_KEY),
    test: async () => {
      const response = await fetch(
        `https://api.tomtom.com/routing/1/calculateRoute/28.6139,77.2090:28.5672,77.2100/json?key=${encodeURIComponent(process.env.TOMTOM_API_KEY)}`,
        { cache: "no-store" },
      );
      return response.ok;
    },
  },
  {
    name: "Mappls Routing",
    configured: () => Boolean(process.env.MAPPLS_API_KEY),
  },
  {
    name: "Google Maps Platform",
    configured: () => Boolean((process.env.GOOGLE_MAPS_API_KEY || process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY || "").trim()),
    test: async () => {
      const apiKey = (process.env.GOOGLE_MAPS_API_KEY || process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY || "").trim();
      const response = await fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Api-Key": apiKey,
          "X-Goog-FieldMask": "routes.duration,routes.distanceMeters",
          "X-Goog-Maps-Solution-ID": "gmp_mcp_codeassist_v1_aistudio",
        },
        body: JSON.stringify({
          origin: { location: { latLng: { latitude: 28.6139, longitude: 77.209 } } },
          destination: { location: { latLng: { latitude: 28.5672, longitude: 77.21 } } },
          travelMode: "DRIVE",
        }),
        cache: "no-store",
      });
      return response.ok;
    },
  },
  {
    name: "OpenRouteService",
    configured: () => Boolean(process.env.OPENROUTESERVICE_API_KEY),
    test: async () => {
      const response = await fetch("https://api.openrouteservice.org/v2/directions/foot-walking", {
        method: "POST",
        headers: {
          Authorization: process.env.OPENROUTESERVICE_API_KEY,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ coordinates: [[8.681495, 49.41461], [8.687872, 49.420318]] }),
        cache: "no-store",
      });
      return response.ok;
    },
  },
  {
    name: "data.gov.in",
    configured: () => Boolean(process.env.DATA_GOV_IN_API_KEY && process.env.DATA_GOV_IN_RESOURCE_ID),
    test: async () => {
      const url = new URL(`https://api.data.gov.in/resource/${encodeURIComponent(process.env.DATA_GOV_IN_RESOURCE_ID)}`);
      url.searchParams.set("api-key", process.env.DATA_GOV_IN_API_KEY);
      url.searchParams.set("format", "json");
      url.searchParams.set("limit", "1");
      const response = await fetch(url, { cache: "no-store" });
      return response.ok;
    },
  },
  {
    name: "JaaS",
    configured: () => Boolean((process.env.JAAS_APP_ID || "").trim()),
    test: async () => {
      const response = await fetch(`https://8x8.vc/${encodeURIComponent(process.env.JAAS_APP_ID.trim())}/config.js`, {
        cache: "no-store",
      });
      return response.ok;
    },
  },
  {
    name: "Razorpay TEST",
    configured: () => Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET),
    test: async () => {
      const credentials = Buffer.from(`${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`).toString("base64");
      const response = await fetch("https://api.razorpay.com/v1/payments?count=1", {
        headers: { Authorization: `Basic ${credentials}` },
        cache: "no-store",
      });
      return response.ok;
    },
  },
  {
    name: "Razorpay Webhook",
    configured: () => Boolean(process.env.RAZORPAY_WEBHOOK_SECRET),
  },
  {
    name: "WhatsApp Bot",
    configured: () => isWhatsAppConfigured(getActiveWhatsAppProviderName()),
    test: async () => {
      const provider = getActiveWhatsAppProviderName();
      if (provider === "twilio") {
        const sid = process.env.TWILIO_ACCOUNT_SID;
        const token = process.env.TWILIO_AUTH_TOKEN;
        const auth = Buffer.from(`${sid}:${token}`).toString("base64");
        const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}.json`, {
          headers: { Authorization: `Basic ${auth}` },
          cache: "no-store",
        });
        return response.ok;
      }
      const response = await fetch(`https://graph.facebook.com/v20.0/${encodeURIComponent(process.env.META_WHATSAPP_PHONE_NUMBER_ID)}`, {
        headers: { Authorization: `Bearer ${process.env.META_WHATSAPP_TOKEN}` },
        cache: "no-store",
      });
      return response.ok;
    },
  },
  {
    name: "Telegram Bot",
    configured: () => isTelegramConfigured(),
    test: async () => checkTelegramChat(getTelegramConfig().chatId),
  },
  {
    name: "Telegram SOS Chat",
    configured: () => isTelegramConfigured({ emergency: true }),
    test: async () => checkTelegramChat(getTelegramConfig().emergencyChatId),
  },
  {
    name: "SOS Emergency",
    configured: () => Boolean(process.env.DATABASE_URL),
    test: async () => {
      const prisma = getPrisma();
      if (!prisma) return false;
      const tables = await prisma.$queryRaw`SELECT to_regclass('sos_events')::text AS sos_table`;
      return Boolean(tables[0]?.sos_table);
    },
  },
  {
    name: "Hospital Live Feed API (HMS)",
    configured: () => Boolean((process.env.HOSPITAL_BED_API_KEY || "").trim() || process.env.DATABASE_URL),
    test: async () => {
      const { getLiveHospitals } = await import("../../../lib/hospital-inventory");
      const res = await getLiveHospitals();
      return {
        ok: Array.isArray(res?.hospitals) && res.hospitals.length > 0,
        detail: `${res?.source || "live"} (${res?.hospitals?.length || 0} hospitals)`,
      };
    },
  },
  {
    name: "Overpass",
    configured: () => true,
    test: async () => {
      const endpoints = process.env.OVERPASS_API_URL
        ? [process.env.OVERPASS_API_URL]
        : [
            "https://overpass-api.de/api/interpreter",
            "https://overpass.kumi.systems/api/interpreter",
            "https://overpass.private.coffee/api/interpreter",
            "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
          ];
      try {
        const ok = await Promise.any(
          endpoints.map(async (endpoint) => {
            const response = await fetch(endpoint, {
              method: "POST",
              headers: { "Content-Type": "application/x-www-form-urlencoded" },
              body: "data=%5Bout%3Ajson%5D%5Btimeout%3A6%5D%3Bnode%28around%3A100%2C28.6139%2C77.2090%29%5Bamenity%3Dhospital%5D%3Bout%201%3B",
              signal: AbortSignal.timeout(8000),
              cache: "no-store",
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            return true;
          }),
        );
        return Boolean(ok);
      } catch {
        return { ok: false, detail: "mirror timeout" };
      }
    },
  },
];

export async function GET(request) {
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const now = Date.now();
  for (const [address, entry] of requestLimits) {
    if (entry.resetAt <= now) requestLimits.delete(address);
  }
  const limit = requestLimits.get(ip);
  if (limit && limit.resetAt > now && limit.count >= 30) {
    return Response.json({ error: "Setup checks are temporarily rate limited." }, { status: 429 });
  }
  requestLimits.set(ip, limit && limit.resetAt > now
    ? { count: limit.count + 1, resetAt: limit.resetAt }
    : { count: 1, resetAt: now + 60_000 });

  const [results, telegramWebhook] = await Promise.all([
    Promise.all(checks.map(async (check) => {
      const configured = check.configured();
      if (!configured) return { name: check.name, configured, ok: false, state: "unconfigured" };
      if (!check.test) return { name: check.name, configured, ok: false, state: "unverified" };
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12000);
      try {
        const raw = await Promise.race([
          check.test(),
          new Promise((resolve) => controller.signal.addEventListener("abort", () => resolve({ ok: false, detail: "timeout" }), { once: true })),
        ]);
        const ok = typeof raw === "object" && raw !== null ? Boolean(raw.ok) : Boolean(raw);
        const detail = typeof raw === "object" && raw !== null && raw.detail ? raw.detail : undefined;
        return { name: check.name, configured, ok, state: ok ? "live" : "unavailable", ...(detail ? { detail } : {}) };
      } catch (error) {
        warnThrottled(`setup-check:${check.name}`, 300_000, `Setup health check unavailable for ${check.name}:`, error?.name || "provider error");
        return { name: check.name, configured, ok: false, state: "unavailable" };
      } finally {
        clearTimeout(timeout);
      }
    })),
    getTelegramWebhookInfo().catch(() => ({
      configured: false,
      ok: false,
      urlSet: false,
      allowedUpdates: [],
      pendingUpdateCount: 0,
    })),
  ]);

  const routingStatus = getConfiguredRoutingProviders();

  return Response.json(
    {
      integrations: results,
      routingStatus,
      telegramWebhook,
      checkedAt: new Date().toISOString(),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
