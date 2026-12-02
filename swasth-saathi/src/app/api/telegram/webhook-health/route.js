import { getTelegramWebhookInfo, setTelegramWebhook } from "../../../../lib/telegram";
import { getPublicBaseUrl, isLocalhostOrigin } from "../../../../lib/url";

export const dynamic = "force-dynamic";

async function checkWebhook() {
  const info = await getTelegramWebhookInfo();
  const allowed = Array.isArray(info.allowedUpdates) ? info.allowedUpdates : [];
  const hasRequiredUpdates =
    allowed.includes("message") &&
    allowed.includes("edited_message") &&
    allowed.includes("callback_query");

  return {
    ...info,
    hasRequiredUpdates,
    checkedAt: new Date().toISOString(),
  };
}

export async function GET() {
  const payload = await checkWebhook();
  return Response.json(payload, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request) {
  const body = await request.json().catch(() => ({}));
  if (body?.action === "register") {
    const baseUrl = getPublicBaseUrl(request);
    if (!baseUrl || isLocalhostOrigin(baseUrl)) {
      const current = await checkWebhook();
      return Response.json(
        {
          ...current,
          registered: false,
          error: "A public HTTPS domain is required to register Telegram webhook.",
        },
        { status: 400 },
      );
    }
    const webhookUrl = `${baseUrl}/api/telegram/webhook`;
    const reg = await setTelegramWebhook({ webhookUrl });
    const updated = await checkWebhook();
    return Response.json(
      {
        ...updated,
        registered: Boolean(reg?.ok),
        webhookUrl,
        description: reg?.description || null,
      },
      { status: reg?.ok ? 200 : 502, headers: { "Cache-Control": "no-store" } },
    );
  }

  const payload = await checkWebhook();
  return Response.json(payload, { headers: { "Cache-Control": "no-store" } });
}
