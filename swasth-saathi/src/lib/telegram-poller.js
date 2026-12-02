import { getTelegramConfig, getTelegramWebhookInfo } from "./telegram";
import { processTelegramWebhookUpdate } from "./telegram-webhook";

function getPollerState() {
  if (!globalThis.__swasthTgPoller) {
    globalThis.__swasthTgPoller = {
      lastPollAt: 0,
      lastWebhookCheckAt: 0,
      webhookUrlSet: false,
      offset: 0,
      inFlight: false,
    };
  }
  return globalThis.__swasthTgPoller;
}

export async function syncTelegramUpdatesIfNoWebhook({ prisma = null, supabase = null } = {}) {
  if (process.env.VITEST || process.env.NODE_ENV === "test") {
    return { skipped: true, reason: "test-env" };
  }

  const cfg = getTelegramConfig();
  if (!cfg.botToken) {
    return { skipped: true, reason: "unconfigured" };
  }

  const state = getPollerState();
  const now = Date.now();
  if (state.inFlight || now - state.lastPollAt < 3000) {
    return { skipped: true, reason: "throttled" };
  }

  state.inFlight = true;
  state.lastPollAt = now;

  try {
    if (now - state.lastWebhookCheckAt > 60_000) {
      const info = await getTelegramWebhookInfo().catch(() => null);
      state.lastWebhookCheckAt = now;
      if (info?.ok) {
        state.webhookUrlSet = Boolean(info.urlSet);
      }
    }

    if (state.webhookUrlSet) {
      return { skipped: true, reason: "webhook-active" };
    }

    const endpoint = new URL(`https://api.telegram.org/bot${encodeURIComponent(cfg.botToken)}/getUpdates`);
    if (state.offset > 0) endpoint.searchParams.set("offset", String(state.offset));
    endpoint.searchParams.set("limit", "25");
    endpoint.searchParams.set("timeout", "0");
    endpoint.searchParams.set("allowed_updates", JSON.stringify(["message", "edited_message", "callback_query"]));

    const response = await fetch(endpoint.toString(), {
      cache: "no-store",
      signal: AbortSignal.timeout(4500),
    });
    if (!response.ok) {
      return { ok: false, status: response.status, processed: 0 };
    }

    const data = await response.json().catch(() => null);
    const updates = Array.isArray(data?.result) ? data.result : [];
    let processed = 0;
    for (const update of updates) {
      if (typeof update.update_id === "number" && update.update_id >= state.offset) {
        state.offset = update.update_id + 1;
      }
      await processTelegramWebhookUpdate({ update, prisma, supabase }).catch(() => {});
      processed += 1;
    }

    return { ok: true, processed, offset: state.offset };
  } catch {
    return { ok: false, processed: 0 };
  } finally {
    state.inFlight = false;
  }
}
