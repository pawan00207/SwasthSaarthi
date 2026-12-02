import { warnOnce, warnThrottled } from "./logger";

const DEDUPE_TTL_MS = 60_000;
const LOG_BUFFER_MAX = 50;

function getDedupeStore() {
  if (!globalThis.__swasthTelegramDedupe) {
    globalThis.__swasthTelegramDedupe = new Map();
  }
  return globalThis.__swasthTelegramDedupe;
}

function getLogBuffer() {
  if (!globalThis.__swasthTelegramLogBuffer) {
    globalThis.__swasthTelegramLogBuffer = [];
  }
  return globalThis.__swasthTelegramLogBuffer;
}

function pruneDedupeStore(store, now = Date.now()) {
  for (const [key, expiresAt] of store.entries()) {
    if (expiresAt <= now) {
      store.delete(key);
    }
  }
}

export function getTelegramConfig() {
  return {
    botToken: (
      process.env.TELEGRAM_BOT_TOKEN ||
      process.env.TELEGRAM_CHAT_API ||
      process.env.telegram_chat_api ||
      ""
    ).trim(),
    chatId: (
      process.env.TELEGRAM_CHAT_ID ||
      process.env.TELEGRAM_SOS_CHAT_ID ||
      process.env.TELEGRAM_EMERGENCY_CHAT_ID ||
      ""
    ).trim(),
    emergencyChatId: (
      process.env.TELEGRAM_EMERGENCY_CHAT_ID ||
      process.env.TELEGRAM_SOS_CHAT_ID ||
      process.env.TELEGRAM_CHAT_ID ||
      ""
    ).trim(),
    webhookSecret: (process.env.TELEGRAM_WEBHOOK_SECRET || "").trim(),
  };
}

export function isTelegramConfigured({ emergency = false } = {}) {
  const cfg = getTelegramConfig();
  const targetChatId = emergency ? cfg.emergencyChatId : cfg.chatId;
  return Boolean(cfg.botToken && targetChatId);
}

export function maskChatId(chatId) {
  const raw = String(chatId || "").trim();
  if (!raw) return "****";
  if (raw.length <= 4) return "****";
  return `****${raw.slice(-4)}`;
}

function pushMemoryTelegramLog({ direction = "outbound", recipientMask, messageType, status, externalId = null, summary = "" }) {
  const buf = getLogBuffer();
  buf.unshift({
    id: `tg-log-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    direction,
    provider: "telegram",
    recipientMask: recipientMask || "****",
    messageType,
    status,
    externalId: externalId ? String(externalId) : null,
    summary: String(summary || "").slice(0, 180),
    createdAt: new Date().toISOString(),
  });
  if (buf.length > LOG_BUFFER_MAX) {
    buf.length = LOG_BUFFER_MAX;
  }
}

export function getRecentTelegramLogs({ messageType = null, limit = 20 } = {}) {
  const buf = getLogBuffer();
  const filtered = messageType ? buf.filter((entry) => entry.messageType === messageType) : buf;
  return filtered.slice(0, limit);
}

async function logTelegramMessage(prisma, { direction = "outbound", recipientMask, messageType, status, externalId = null, summary = "" }) {
  pushMemoryTelegramLog({ direction, recipientMask, messageType, status, externalId, summary });
  if (!prisma) return;
  try {
    await prisma.messageLog.create({
      data: {
        direction,
        provider: "telegram",
        recipientMask,
        messageType,
        status,
        externalId: externalId ? String(externalId) : null,
      },
    });
  } catch (error) {
    warnOnce("tg-db-log", "Telegram DB message log skipped:", error?.name || "db error");
  }
}

function isTelegramSafeWebUrl(rawUrl) {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(String(rawUrl));
    const host = parsed.hostname.toLowerCase();
    if (["localhost", "127.0.0.1", "0.0.0.0", "::1"].includes(host)) return false;
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function buildSosInlineKeyboard(sosId, { trackingUrl = null } = {}) {
  if (!sosId) return undefined;
  const rows = [];
  if (isTelegramSafeWebUrl(trackingUrl)) {
    const shareUrl = `${trackingUrl}${String(trackingUrl).includes("?") ? "&" : "?"}role=responder&share=1`;
    rows.push([
      { text: "🗺️ Open Live Location Map", url: trackingUrl },
      { text: "🚑 Share Responder Live GPS", url: shareUrl },
    ]);
  }
  rows.push(
    [
      { text: "Acknowledge", callback_data: `sos:ack:${sosId}` },
      { text: "Dispatching", callback_data: `sos:dispatch:${sosId}` },
    ],
    [
      { text: "Resolved", callback_data: `sos:resolve:${sosId}` },
      { text: "Share my location", callback_data: `sos:shareloc:${sosId}` },
    ],
  );
  return { inline_keyboard: rows };
}

export async function sendTelegramMessage({
  text,
  chatId = null,
  emergency = false,
  messageType = "notification",
  dedupeKey = null,
  dedupeTtlMs = DEDUPE_TTL_MS,
  replyMarkup = undefined,
  disableWebPagePreview = true,
  summary = "",
  prisma = null,
}) {
  const cfg = getTelegramConfig();
  const targetChatId = String(chatId || (emergency ? cfg.emergencyChatId : cfg.chatId) || "").trim();
  const recipientMask = maskChatId(targetChatId);
  const cleanText = String(text || "").trim();

  if (!cleanText) {
    return {
      ok: false,
      configured: isTelegramConfigured({ emergency }),
      status: "invalid-message",
      provider: "telegram",
      recipientMask,
    };
  }

  if (!cfg.botToken || !targetChatId) {
    const buf = getLogBuffer();
    const alreadyLoggedUnconfigured = buf.some(
      (entry) => entry.status === "unconfigured" && entry.messageType === messageType,
    );
    if (!alreadyLoggedUnconfigured) {
      pushMemoryTelegramLog({
        recipientMask,
        messageType,
        status: "unconfigured",
        summary: summary || cleanText.split("\n")[0],
      });
    }
    return {
      ok: false,
      configured: false,
      status: "unconfigured",
      provider: "telegram",
      recipientMask,
    };
  }

  if (dedupeKey) {
    const store = getDedupeStore();
    const now = Date.now();
    pruneDedupeStore(store, now);
    const existingExpiry = store.get(dedupeKey);
    if (existingExpiry && existingExpiry > now) {
      return {
        ok: true,
        configured: true,
        deduplicated: true,
        status: "deduplicated",
        provider: "telegram",
        recipientMask,
      };
    }
    store.set(dedupeKey, now + dedupeTtlMs);
  }

  const endpoint = `https://api.telegram.org/bot${encodeURIComponent(cfg.botToken)}/sendMessage`;
  const maxAttempts = 2;
  let lastStatus = null;
  let lastErrorCode = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const requestBody = {
        chat_id: targetChatId,
        text: cleanText,
        disable_web_page_preview: Boolean(disableWebPagePreview),
      };
      if (replyMarkup) {
        requestBody.reply_markup = replyMarkup;
      }

      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(requestBody),
        cache: "no-store",
        signal: AbortSignal.timeout(8000),
      });

      const payload = await response.json().catch(() => ({}));
      if (response.ok && payload?.ok) {
        const messageId = payload?.result?.message_id ?? null;
        await logTelegramMessage(prisma, {
          recipientMask,
          messageType,
          status: "sent",
          externalId: messageId,
          summary: summary || cleanText.split("\n")[0],
        });
        return {
          ok: true,
          configured: true,
          deduplicated: false,
          status: "sent",
          provider: "telegram",
          recipientMask,
          chatId: targetChatId,
          messageId,
        };
      }

      lastStatus = response.status;
      lastErrorCode = payload?.error_code || response.status;
      if (response.status >= 400 && response.status < 500) {
        break;
      }
    } catch (error) {
      lastStatus = 0;
      lastErrorCode = error?.name || "network-error";
    }

    if (attempt < maxAttempts) {
      await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
    }
  }

  warnThrottled(`telegram:send-failed:${messageType}`, 120_000, "Telegram notification delivery failed", {
    messageType,
    recipientMask,
    status: lastStatus,
    errorCode: lastErrorCode,
  });

  await logTelegramMessage(prisma, {
    recipientMask,
    messageType,
    status: "failed",
    summary: summary || cleanText.split("\n")[0],
  });

  return {
    ok: false,
    configured: true,
    deduplicated: false,
    status: "failed",
    provider: "telegram",
    recipientMask,
    chatId: targetChatId,
  };
}

export async function editTelegramMessageText({
  chatId,
  messageId,
  text,
  replyMarkup = undefined,
  disableWebPagePreview = true,
}) {
  const cfg = getTelegramConfig();
  const targetChatId = String(chatId || cfg.emergencyChatId || cfg.chatId || "").trim();
  const cleanText = String(text || "").trim();
  if (!cfg.botToken || !targetChatId || !messageId || !cleanText) {
    return { ok: false, status: "unconfigured" };
  }
  try {
    const endpoint = `https://api.telegram.org/bot${encodeURIComponent(cfg.botToken)}/editMessageText`;
    const body = {
      chat_id: targetChatId,
      message_id: Number(messageId),
      text: cleanText,
      disable_web_page_preview: Boolean(disableWebPagePreview),
    };
    if (replyMarkup) body.reply_markup = replyMarkup;
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
    const payload = await response.json().catch(() => ({}));
    return {
      ok: Boolean(response.ok && payload?.ok),
      messageId: payload?.result?.message_id ?? messageId,
      status: response.ok && payload?.ok ? "edited" : "failed",
    };
  } catch {
    return { ok: false, status: "failed" };
  }
}

export async function sendTelegramLocation({
  latitude,
  longitude,
  chatId = null,
  emergency = false,
  prisma = null,
}) {
  const cfg = getTelegramConfig();
  const targetChatId = String(chatId || (emergency ? cfg.emergencyChatId : cfg.chatId) || "").trim();
  const recipientMask = maskChatId(targetChatId);
  if (!cfg.botToken || !targetChatId) {
    return { ok: false, configured: false, status: "unconfigured", provider: "telegram", recipientMask };
  }
  try {
    const endpoint = `https://api.telegram.org/bot${encodeURIComponent(cfg.botToken)}/sendLocation`;
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: targetChatId,
        latitude: Number(latitude),
        longitude: Number(longitude),
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
    const payload = await response.json().catch(() => ({}));
    const ok = Boolean(response.ok && payload?.ok);
    const messageId = payload?.result?.message_id ?? null;
    await logTelegramMessage(prisma, {
      recipientMask,
      messageType: "telegram_test_location",
      status: ok ? "sent" : "failed",
      externalId: messageId,
      summary: `Test location (${Number(latitude).toFixed(4)}, ${Number(longitude).toFixed(4)})`,
    });
    return {
      ok,
      configured: true,
      status: ok ? "sent" : "failed",
      provider: "telegram",
      recipientMask,
      messageId,
    };
  } catch {
    return {
      ok: false,
      configured: true,
      status: "failed",
      provider: "telegram",
      recipientMask,
    };
  }
}

export async function answerTelegramCallbackQuery({ callbackQueryId, text = "", showAlert = false }) {
  const cfg = getTelegramConfig();
  if (!cfg.botToken || !callbackQueryId) return { ok: false };
  try {
    const endpoint = `https://api.telegram.org/bot${encodeURIComponent(cfg.botToken)}/answerCallbackQuery`;
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        callback_query_id: callbackQueryId,
        text: text ? String(text).slice(0, 180) : undefined,
        show_alert: Boolean(showAlert),
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(6000),
    });
    const payload = await response.json().catch(() => ({}));
    return { ok: Boolean(response.ok && payload?.ok) };
  } catch {
    return { ok: false };
  }
}

export async function getTelegramWebhookInfo() {
  const cfg = getTelegramConfig();
  if (!cfg.botToken) {
    return { configured: false, ok: false, urlSet: false, allowedUpdates: [], pendingUpdateCount: 0 };
  }
  try {
    const endpoint = `https://api.telegram.org/bot${encodeURIComponent(cfg.botToken)}/getWebhookInfo`;
    const response = await fetch(endpoint, { cache: "no-store", signal: AbortSignal.timeout(6000) });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !payload?.ok) {
      return { configured: true, ok: false, urlSet: false, allowedUpdates: [], pendingUpdateCount: 0 };
    }
    const info = payload.result || {};
    let urlHost = null;
    if (info.url) {
      try {
        urlHost = new URL(info.url).host;
      } catch {
        urlHost = "configured";
      }
    }
    return {
      configured: true,
      ok: true,
      urlSet: Boolean(info.url),
      urlHost,
      hasCustomCertificate: Boolean(info.has_custom_certificate),
      pendingUpdateCount: Number(info.pending_update_count || 0),
      allowedUpdates: Array.isArray(info.allowed_updates) ? info.allowed_updates : [],
      lastErrorDate: info.last_error_date ? new Date(info.last_error_date * 1000).toISOString() : null,
      lastErrorMessage: info.last_error_message || null,
      secretTokenConfigured: Boolean(cfg.webhookSecret),
    };
  } catch {
    return { configured: true, ok: false, urlSet: false, allowedUpdates: [], pendingUpdateCount: 0 };
  }
}

export async function setTelegramWebhook({ webhookUrl, secretToken = null }) {
  const cfg = getTelegramConfig();
  if (!cfg.botToken || !webhookUrl) {
    return { ok: false, status: "unconfigured" };
  }
  const secret = (secretToken || cfg.webhookSecret || "").trim();
  const body = {
    url: webhookUrl,
    allowed_updates: ["message", "edited_message", "callback_query"],
  };
  if (secret) body.secret_token = secret;
  const endpoint = `https://api.telegram.org/bot${encodeURIComponent(cfg.botToken)}/setWebhook`;
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
    signal: AbortSignal.timeout(8000),
  });
  const payload = await response.json().catch(() => ({}));
  return {
    ok: Boolean(response.ok && payload?.ok),
    description: payload?.description || null,
  };
}

export function formatBedRequestTelegramMessage({ bedRequest, hospitalName }) {
  const timestamp = bedRequest.createdAt instanceof Date
    ? bedRequest.createdAt.toISOString()
    : String(bedRequest.createdAt || bedRequest.updatedAt || new Date().toISOString());

  return [
    "🏥 New Hospital Bed Request",
    `Request ID: ${bedRequest.id}`,
    `Hospital: ${hospitalName || bedRequest.hospital?.name || bedRequest.hospitalId}`,
    `Bed Type: ${bedRequest.bedType}`,
    `Status: ${String(bedRequest.status || "pending").toUpperCase()}`,
    `Timestamp: ${timestamp}`,
  ].join("\n");
}

export async function notifyBedRequestTelegram({ bedRequest, hospitalName, prisma = null, dedupeKey = null }) {
  if (!bedRequest?.id) {
    return { ok: false, configured: isTelegramConfigured(), status: "invalid-request", provider: "telegram" };
  }
  const text = formatBedRequestTelegramMessage({ bedRequest, hospitalName });
  return sendTelegramMessage({
    text,
    messageType: "bed_request_telegram",
    dedupeKey: dedupeKey || `bed_request:${bedRequest.id}`,
    summary: `Bed request ${bedRequest.bedType} at ${hospitalName || bedRequest.hospitalId}`,
    prisma,
  });
}

export function formatSosAlertTelegramMessage({ sosEvent, locationShared = false, trackingUrl = null }) {
  const timestamp = sosEvent.createdAt instanceof Date
    ? sosEvent.createdAt.toISOString()
    : String(sosEvent.createdAt || new Date().toISOString());

  const header = sosEvent.isDrill
    ? "🚨 EMERGENCY SOS ALERT (TEST DRILL)"
    : "🚨 EMERGENCY SOS ALERT";

  const lines = [
    header,
    `SOS ID: ${sosEvent.id}`,
    `Alert Status: ${String(sosEvent.status || "sent").toUpperCase()}`,
    `Needed Bed: ${sosEvent.neededBedType || "ICU"}`,
    `Timestamp: ${timestamp}`,
  ];

  if (trackingUrl) {
    lines.push(`Live Updating Map (Website): ${trackingUrl}`);
  }

  if (locationShared) {
    const hasCoords = Number.isFinite(Number(sosEvent.latitude)) && Number.isFinite(Number(sosEvent.longitude));
    const hasAddress = typeof sosEvent.addressText === "string" && sosEvent.addressText.trim().length > 0;
    if (hasCoords) {
      lines.push(`Location: https://www.google.com/maps?q=${sosEvent.latitude},${sosEvent.longitude}`);
    }
    if (hasAddress) {
      lines.push(`Landmark: ${sosEvent.addressText.trim()}`);
    }
    if (!hasCoords && !hasAddress) {
      lines.push("Location: Shared (coordinates unavailable)");
    }
  } else {
    lines.push("Location: Not shared by patient");
  }

  return lines.join("\n");
}

export async function notifySosAlertTelegram({
  sosEvent,
  locationShared = false,
  trackingUrl = null,
  prisma = null,
  dedupeKey = null,
}) {
  if (!sosEvent?.id) {
    return { ok: false, configured: isTelegramConfigured({ emergency: true }), status: "invalid-sos", provider: "telegram" };
  }
  const text = formatSosAlertTelegramMessage({ sosEvent, locationShared, trackingUrl });
  return sendTelegramMessage({
    text,
    emergency: true,
    messageType: "sos_alert_telegram",
    dedupeKey: dedupeKey || `sos:${sosEvent.id}`,
    replyMarkup: buildSosInlineKeyboard(sosEvent.id, { trackingUrl }),
    summary: `SOS ${sosEvent.isDrill ? "(Drill)" : ""} ${sosEvent.id}`,
    prisma,
  });
}

export function formatSosRouteFollowUpMessage({ sosEvent, bestHospital, trackingUrl = null }) {
  const header = sosEvent?.isDrill
    ? "🚑 ROUTE & HOSPITAL UPDATE (TEST DRILL)"
    : "🚑 ROUTE & HOSPITAL UPDATE";

  const needed = sosEvent?.neededBedType || "ICU";
  const etaText = bestHospital?.etaMinutes != null
    ? `${bestHospital.etaMinutes} min (${bestHospital.distanceKm ?? "?"} km)`
    : `${bestHospital?.distanceKm ?? "?"} km`;
  const bedText = bestHospital?.bedCount != null
    ? `${bestHospital.bedCount} ${needed} bed(s) · ${bestHospital.freshnessLabel || "Updated"}`
    : `${needed} bed status unverified`;
  const trafficText = bestHospital?.route?.liveTraffic
    ? `Traffic: ${bestHospital.congestionLevel || "moderate"}`
    : "No live traffic data";
  const dirLink = Number.isFinite(Number(bestHospital?.lat)) && Number.isFinite(Number(bestHospital?.lng))
    ? (Number.isFinite(Number(sosEvent?.latitude)) && Number.isFinite(Number(sosEvent?.longitude))
      ? `https://www.google.com/maps/dir/?api=1&origin=${sosEvent.latitude},${sosEvent.longitude}&destination=${bestHospital.lat},${bestHospital.lng}&travelmode=driving`
      : `https://www.google.com/maps?q=${bestHospital.lat},${bestHospital.lng}`)
    : null;

  return [
    header,
    `SOS ID: ${sosEvent?.id}`,
    `Status: ${String(sosEvent?.status || "sent").toUpperCase()}`,
    `Chosen Hospital: ${bestHospital?.name || "Nearest hospital"}`,
    `ETA & Distance: ${etaText}`,
    `Beds: ${bedText}`,
    `Routing: ${bestHospital?.route?.providerLabel || "Routing"} · ${trafficText}`,
    ...(trackingUrl ? [`Live Updating Map (Website): ${trackingUrl}`] : []),
    ...(dirLink ? [`Directions: ${dirLink}`] : []),
  ].join("\n");
}

export async function notifySosRouteFollowUpTelegram({
  sosEvent,
  bestHospital,
  trackingUrl = null,
  messageId = null,
  chatId = null,
  prisma = null,
}) {
  if (!sosEvent?.id || !bestHospital?.name) return { ok: false, status: "invalid-route" };
  const text = formatSosRouteFollowUpMessage({ sosEvent, bestHospital, trackingUrl });
  const replyMarkup = buildSosInlineKeyboard(sosEvent.id, { trackingUrl });

  if (messageId && chatId) {
    const baseText = formatSosAlertTelegramMessage({
      sosEvent,
      locationShared: Boolean(sosEvent.latitude != null || sosEvent.addressText),
      trackingUrl,
    });
    const combined = `${baseText}\n\n${text}`;
    const edited = await editTelegramMessageText({
      chatId,
      messageId,
      text: combined,
      replyMarkup,
    });
    if (edited.ok) return edited;
  }

  return sendTelegramMessage({
    text,
    chatId,
    emergency: true,
    messageType: "sos_route_telegram",
    dedupeKey: `sos-route:${sosEvent.id}:${bestHospital.id}`,
    replyMarkup,
    summary: `Route -> ${bestHospital.name} (${bestHospital.etaMinutes ?? "?"} min)`,
    prisma,
  });
}

export function formatSosHospitalPreAlertTelegramMessage({ sosEvent, hospitalName, bedType }) {
  const timestamp = sosEvent.createdAt instanceof Date
    ? sosEvent.createdAt.toISOString()
    : String(sosEvent.createdAt || new Date().toISOString());
  const header = sosEvent.isDrill
    ? "🚨 TEST HOSPITAL PRE-ALERT"
    : "🚨 EMERGENCY HOSPITAL PRE-ALERT";

  return [
    header,
    `SOS ID: ${sosEvent.id}`,
    `Hospital: ${hospitalName}`,
    `Bed Type: ${bedType}`,
    `Timestamp: ${timestamp}`,
  ].join("\n");
}

export async function notifySosHospitalPreAlertTelegram({
  sosEvent,
  hospitalName,
  hospitalId,
  bedType,
  prisma = null,
}) {
  if (!sosEvent?.id || !hospitalName || !hospitalId || !bedType) {
    return {
      ok: false,
      configured: isTelegramConfigured({ emergency: true }),
      status: "invalid-prealert",
      provider: "telegram",
    };
  }

  return sendTelegramMessage({
    text: formatSosHospitalPreAlertTelegramMessage({ sosEvent, hospitalName, bedType }),
    emergency: true,
    messageType: "sos_hospital_prealert_telegram",
    dedupeKey: `sos-prealert:${sosEvent.id}:${hospitalId}`,
    dedupeTtlMs: 2 * 60 * 60 * 1000,
    summary: `Pre-alert ${hospitalName} (${bedType})`,
    prisma,
  });
}

export function formatPaymentSettlementTelegramMessage({
  billNumber,
  hospitalName,
  amountInr,
  paymentId,
  status = "PAID",
  timestamp = new Date().toISOString(),
}) {
  return [
    "💳 Care Wallet Hospital Settlement",
    `Invoice: ${billNumber}`,
    `Hospital: ${hospitalName || "Partner Hospital"}`,
    `Amount: Rs. ${Number(amountInr || 0).toFixed(2)}`,
    `Status: ${String(status).toUpperCase()}`,
    ...(paymentId ? [`Payment Ref: ${paymentId}`] : []),
    `Timestamp: ${timestamp}`,
  ].join("\n");
}

export async function notifyPaymentSettlementTelegram({
  billNumber,
  hospitalName,
  amountInr,
  paymentId = "",
  prisma = null,
  dedupeKey = null,
}) {
  if (!billNumber) {
    return { ok: false, configured: isTelegramConfigured(), status: "invalid-payment", provider: "telegram" };
  }
  const text = formatPaymentSettlementTelegramMessage({
    billNumber,
    hospitalName,
    amountInr,
    paymentId,
  });
  return sendTelegramMessage({
    text,
    messageType: "payment_settlement_telegram",
    dedupeKey: dedupeKey || `payment:${paymentId || billNumber}`,
    summary: `Payment settlement ${billNumber}`,
    prisma,
  });
}

export function clearTelegramDedupeForTests() {
  getDedupeStore().clear();
}

export function clearTelegramLogsForTests() {
  getLogBuffer().length = 0;
}

