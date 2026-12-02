import { timingSafeEqual } from "node:crypto";
import { getPrisma } from "../../../../lib/prisma";
import { getSupabaseAdmin } from "../../../../lib/supabase/server";
import { getTelegramConfig } from "../../../../lib/telegram";
import { processTelegramWebhookUpdate } from "../../../../lib/telegram-webhook";

export const dynamic = "force-dynamic";

function verifyTelegramSecret(request) {
  const cfg = getTelegramConfig();
  if (!cfg.webhookSecret) return true;
  const header = (request.headers.get("x-telegram-bot-api-secret-token") || "").trim();
  if (!header) return false;
  const expected = Buffer.from(cfg.webhookSecret, "utf8");
  const actual = Buffer.from(header, "utf8");
  if (expected.length !== actual.length) return false;
  return timingSafeEqual(expected, actual);
}

export async function POST(request) {
  if (!verifyTelegramSecret(request)) {
    return Response.json({ error: "Invalid Telegram webhook secret." }, { status: 401 });
  }

  const update = await request.json().catch(() => null);
  if (!update || typeof update !== "object") {
    return Response.json({ error: "Invalid update payload." }, { status: 400 });
  }

  const prisma = getPrisma();
  const supabase = getSupabaseAdmin();
  const result = await processTelegramWebhookUpdate({ update, prisma, supabase });
  return Response.json(result.body, { status: result.status });
}
