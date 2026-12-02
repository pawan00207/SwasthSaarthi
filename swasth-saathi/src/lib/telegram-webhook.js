import { publishRealtime } from "./realtime-server";
import {
  answerTelegramCallbackQuery,
  buildSosInlineKeyboard,
  editTelegramMessageText,
  sendTelegramMessage,
} from "./telegram";
import {
  findMemorySosEventForTelegram,
  getMemorySosEventById,
  saveMemoryResponderLocation,
  saveMemorySosEvent,
} from "./sos-live-store";

async function resolveTargetSosEvent({ prisma, replyToMessageId, chatId, explicitEventId = null }) {
  if (explicitEventId) {
    if (prisma) {
      try {
        const found = await prisma.sosEvent.findUnique({ where: { id: explicitEventId } });
        if (found) return found;
      } catch {
        // Fallback to memory
      }
    }
    const mem = getMemorySosEventById(explicitEventId);
    if (mem) return mem;
  }

  if (prisma) {
    try {
      if (replyToMessageId) {
        const byReply = await prisma.sosEvent.findFirst({
          where: { telegramMessageId: String(replyToMessageId) },
          orderBy: { createdAt: "desc" },
        });
        if (byReply) return byReply;
      }
      if (chatId) {
        const byChat = await prisma.sosEvent.findFirst({
          where: {
            telegramChatId: String(chatId),
            status: { notIn: ["resolved", "cancelled"] },
          },
          orderBy: { createdAt: "desc" },
        });
        if (byChat) return byChat;
      }
      const latestOpen = await prisma.sosEvent.findFirst({
        where: { status: { notIn: ["resolved", "cancelled"] } },
        orderBy: { createdAt: "desc" },
      });
      if (latestOpen) return latestOpen;
    } catch {
      // Fallback to memory store
    }
  }

  return findMemorySosEventForTelegram({ replyToMessageId, chatId });
}

async function updateSosStatusFromTelegram({ prisma, supabase, eventId, status }) {
  const now = new Date();
  const data = { status };
  if (status === "acknowledged") data.acknowledgedAt = now;
  if (status === "resolved") {
    data.resolvedAt = now;
    data.trackingRevokedAt = now;
  }

  if (prisma && !String(eventId).startsWith("SOS-LIVE-")) {
    try {
      await prisma.sosEvent.update({ where: { id: eventId }, data });
    } catch {
      // Fall through to Supabase/memory
    }
  }

  if (supabase && !String(eventId).startsWith("SOS-LIVE-")) {
    try {
      await supabase
        .from("sos_events")
        .update({
          status,
          ...(status === "acknowledged" ? { acknowledged_at: now.toISOString() } : {}),
          ...(status === "resolved" ? { resolved_at: now.toISOString() } : {}),
        })
        .eq("id", eventId);
    } catch {
      // Ignore
    }
  }

  const mem = getMemorySosEventById(eventId);
  if (mem) {
    saveMemorySosEvent({
      ...mem,
      status,
      ...(status === "acknowledged" ? { acknowledgedAt: now.toISOString() } : {}),
      ...(status === "resolved" ? { resolvedAt: now.toISOString() } : {}),
      updatedAt: now.toISOString(),
    });
  } else {
    saveMemorySosEvent({
      id: eventId,
      status,
      updatedAt: now.toISOString(),
    });
  }

  const payload = {
    eventId,
    status,
    updatedAt: now.toISOString(),
  };

  await Promise.all([
    publishRealtime(`sos-event-${eventId}`, "updated", payload, { private: true }),
    publishRealtime(`sos-track-${eventId}`, "updated", payload, { private: false }),
  ]);

  return payload;
}

export async function persistResponderLocation({
  prisma,
  supabase,
  eventId,
  chatId,
  lat,
  lng,
  accuracy,
  isLive,
  responderLabel,
}) {
  const now = new Date();
  const nowIso = now.toISOString();

  if (prisma && !String(eventId).startsWith("SOS-LIVE-")) {
    try {
      await prisma.sosResponderLocation.create({
        data: {
          eventId,
          chatId: chatId ? String(chatId) : null,
          responderLabel: responderLabel || "Responder",
          latitude: Number(lat),
          longitude: Number(lng),
          accuracy: Number.isFinite(Number(accuracy)) ? Number(accuracy) : null,
          isLive: Boolean(isLive),
          updatedAt: now,
        },
      });
    } catch {
      // Fallback to Supabase / memory
    }
  }

  if (supabase && !String(eventId).startsWith("SOS-LIVE-")) {
    try {
      await supabase.from("sos_responder_locations").insert({
        event_id: eventId,
        chat_id: chatId ? String(chatId) : null,
        responder_label: responderLabel || "Responder",
        latitude: Number(lat),
        longitude: Number(lng),
        accuracy: Number.isFinite(Number(accuracy)) ? Number(accuracy) : null,
        is_live: Boolean(isLive),
        updated_at: nowIso,
      });
    } catch {
      // Ignore REST error
    }
  }

  const saved = saveMemoryResponderLocation(eventId, {
    latitude: Number(lat),
    longitude: Number(lng),
    accuracy,
    chatId,
    responderLabel,
    isLive,
    updatedAt: nowIso,
  });

  // Broadcast IDs, coordinates, responder callsign, and timestamp (no PII)
  const broadcastPayload = {
    eventId,
    lat: Number(lat),
    lng: Number(lng),
    accuracy: Number.isFinite(Number(accuracy)) ? Number(accuracy) : null,
    responderLabel: responderLabel || "Responder",
    isLive: Boolean(isLive),
    updatedAt: nowIso,
  };

  await Promise.all([
    publishRealtime(`sos-event-${eventId}`, "responder_location", broadcastPayload, { private: true }),
    publishRealtime(`sos-track-${eventId}`, "responder_location", broadcastPayload, { private: false }),
  ]);

  return saved;
}

export async function processTelegramWebhookUpdate({ update, prisma = null, supabase = null, explicitEventId = null }) {
  // 1. Handle inline button callbacks (Acknowledge, Dispatching, Resolved, Share my location)
  if (update.callback_query) {
    const cq = update.callback_query;
    const rawData = String(cq.data || "");
    const parts = rawData.split(":");
    const chatId = cq.message?.chat?.id ? String(cq.message.chat.id) : null;
    const chatType = cq.message?.chat?.type || "private";
    const messageId = cq.message?.message_id ?? null;

    if (parts[0] === "sos" && parts.length >= 3) {
      const action = parts[1];
      const eventId = parts.slice(2).join(":");

      if (action === "ack" || action === "dispatch" || action === "resolve") {
        const nextStatus = action === "ack"
          ? "acknowledged"
          : action === "dispatch"
            ? "dispatching"
            : "resolved";

        await updateSosStatusFromTelegram({ prisma, supabase, eventId, status: nextStatus });

        const label = nextStatus.toUpperCase();
        await answerTelegramCallbackQuery({
          callbackQueryId: cq.id,
          text: `SOS ${eventId.slice(0, 12)} marked ${label}`,
        });

        if (chatId && messageId && cq.message?.text) {
          const memEvent = getMemorySosEventById(eventId);
          const storedTrackingUrl = memEvent?.trackingUrl || null;
          const updatedLines = cq.message.text
            .split("\n")
            .filter((line) => !line.startsWith("Responder Update:"));
          updatedLines.push(`Responder Update: ${label} (${new Date().toISOString()})`);
          await editTelegramMessageText({
            chatId,
            messageId,
            text: updatedLines.join("\n"),
            replyMarkup: action === "resolve" ? undefined : buildSosInlineKeyboard(eventId, { trackingUrl: storedTrackingUrl }),
          });
        }

        return { status: 200, body: { ok: true, handled: "callback_query", action, eventId, status: nextStatus } };
      }

      if (action === "shareloc") {
        await answerTelegramCallbackQuery({
          callbackQueryId: cq.id,
          text: "Open our live tracking link or share your Telegram location to stream coordinates.",
        });

        if (chatId) {
          const memEvent = getMemorySosEventById(eventId);
          const trackingUrl = memEvent?.trackingUrl || null;
          const webShareUrl = trackingUrl
            ? `${trackingUrl}${trackingUrl.includes("?") ? "&" : "?"}role=responder&share=1`
            : null;
          const isPrivate = chatType === "private";
          const instructionText = [
            isPrivate
              ? `Tap "Share my current location" below or use Telegram Attachment (📎) -> Location -> Share My Live Location for SOS ${eventId}.`
              : `To stream live GPS for SOS ${eventId}: open our live tracker link below OR tap Telegram Paperclip (📎) -> Location -> Share My Live Location.`,
            ...(webShareUrl ? [`Website Live GPS Share: ${webShareUrl}`] : []),
          ].join("\n");

          const promptMarkup = isPrivate
            ? {
                keyboard: [[{ text: "Share my current location", request_location: true }]],
                resize_keyboard: true,
                one_time_keyboard: true,
              }
            : webShareUrl
              ? {
                  inline_keyboard: [[{ text: "🚑 Open Live GPS Share on Website", url: webShareUrl }]],
                }
              : undefined;

          await sendTelegramMessage({
            chatId,
            text: instructionText,
            messageType: "sos_shareloc_prompt",
            replyMarkup: promptMarkup,
            prisma,
          });
        }

        return { status: 200, body: { ok: true, handled: "callback_query", action: "shareloc", eventId } };
      }
    }

    await answerTelegramCallbackQuery({ callbackQueryId: cq.id });
    return { status: 200, body: { ok: true, handled: "callback_query_ignored" } };
  }

  // 2. Handle initial or live edited location messages from responder
  const locMsg = update.edited_message?.location
    ? { msg: update.edited_message, isLive: true }
    : update.message?.location
      ? { msg: update.message, isLive: Boolean(update.message.location.live_period) }
      : null;

  if (locMsg) {
    const { msg, isLive } = locMsg;
    const lat = Number(msg.location.latitude);
    const lng = Number(msg.location.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      return { status: 400, body: { ok: false, error: "Invalid coordinates" } };
    }

    const chatId = msg.chat?.id ? String(msg.chat.id) : null;
    const replyToMessageId = msg.reply_to_message?.message_id ?? null;
    const responderLabel = msg.from?.first_name
      ? `Responder (${String(msg.from.first_name).slice(0, 32)})`
      : "Responder";

    const targetEvent = await resolveTargetSosEvent({
      prisma,
      replyToMessageId,
      chatId,
      explicitEventId,
    });

    if (!targetEvent?.id) {
      if (chatId) {
        await sendTelegramMessage({
          chatId,
          text: "No active open SOS event was found to attach this location. Reply directly to an SOS alert message to link live coordinates.",
          messageType: "sos_location_unmatched",
          prisma,
        });
      }
      return { status: 200, body: { ok: true, handled: "location_unmatched" } };
    }

    const saved = await persistResponderLocation({
      prisma,
      supabase,
      eventId: targetEvent.id,
      chatId,
      lat,
      lng,
      accuracy: msg.location.horizontal_accuracy ?? null,
      isLive,
      responderLabel,
    });

    return {
      status: 200,
      body: {
        ok: true,
        handled: update.edited_message ? "edited_message_location" : "message_location",
        eventId: targetEvent.id,
        responderLocation: {
          eventId: saved.eventId,
          lat: saved.latitude,
          lng: saved.longitude,
          updatedAt: saved.updatedAt,
          isLive: saved.isLive,
          responderLabel: saved.responderLabel,
        },
      },
    };
  }

  return { status: 200, body: { ok: true, handled: "ignored" } };
}
