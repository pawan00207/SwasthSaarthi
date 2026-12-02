import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const STORE_FILE_PATH = path.join(os.tmpdir(), "swasth-sos-live-store.json");

function isTestRuntime() {
  return Boolean(process.env.VITEST || process.env.NODE_ENV === "test");
}

function hydrateStoreFromDisk(store) {
  if (isTestRuntime() || store._hydratedFromDisk) return;
  store._hydratedFromDisk = true;
  try {
    if (!fs.existsSync(STORE_FILE_PATH)) return;
    const raw = fs.readFileSync(STORE_FILE_PATH, "utf8");
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed.events)) {
      for (const record of parsed.events) {
        if (!record?.id) continue;
        store.eventsById.set(record.id, record);
        if (record.trackingTokenHash) store.tokenHashToEventId.set(record.trackingTokenHash, record.id);
        if (record.telegramMessageId) store.telegramMsgToEventId.set(String(record.telegramMessageId), record.id);
        if (record.telegramChatId && !["resolved", "cancelled"].includes(String(record.status || "").toLowerCase())) {
          store.chatIdToLatestEventId.set(String(record.telegramChatId), record.id);
        }
      }
    }
    if (Array.isArray(parsed.responderLocations)) {
      for (const entry of parsed.responderLocations) {
        if (entry?.eventId) {
          store.responderLocationsByEventId.set(entry.eventId, entry);
        }
      }
    }
  } catch {
    // Ignore corrupt temp cache
  }
}

function persistStoreToDisk(store) {
  if (isTestRuntime()) return;
  try {
    const events = [...store.eventsById.values()].slice(-100);
    const responderLocations = [...store.responderLocationsByEventId.values()].slice(-100);
    fs.writeFileSync(
      STORE_FILE_PATH,
      JSON.stringify({ events, responderLocations, savedAt: new Date().toISOString() }),
      "utf8",
    );
  } catch {
    // Non-fatal in read-only filesystems
  }
}

function getStore() {
  if (!globalThis.__swasthSosLiveStore) {
    globalThis.__swasthSosLiveStore = {
      eventsById: new Map(),
      tokenHashToEventId: new Map(),
      telegramMsgToEventId: new Map(),
      chatIdToLatestEventId: new Map(),
      responderLocationsByEventId: new Map(),
      _hydratedFromDisk: false,
    };
  }
  hydrateStoreFromDisk(globalThis.__swasthSosLiveStore);
  return globalThis.__swasthSosLiveStore;
}

export function hashTrackingToken(token) {
  return createHash("sha256").update(String(token || "")).digest("hex");
}

export function createTrackingTokenPair(ttlMs = 2 * 60 * 60 * 1000) {
  const token = randomBytes(24).toString("base64url");
  const tokenHash = hashTrackingToken(token);
  const expiresAt = new Date(Date.now() + ttlMs);
  return { token, tokenHash, expiresAt };
}

export function saveMemorySosEvent(
  event,
  { trackingTokenHash = null, trackingUrl = null, telegramMessageId = null, telegramChatId = null } = {},
) {
  if (!event?.id) return null;
  const store = getStore();
  const prev = store.eventsById.get(event.id) || {};
  const record = {
    ...prev,
    ...event,
    trackingTokenHash: trackingTokenHash || event.trackingTokenHash || prev.trackingTokenHash || null,
    trackingUrl: trackingUrl || event.trackingUrl || prev.trackingUrl || null,
    telegramMessageId: telegramMessageId ? String(telegramMessageId) : (event.telegramMessageId || prev.telegramMessageId || null),
    telegramChatId: telegramChatId ? String(telegramChatId) : (event.telegramChatId || prev.telegramChatId || null),
    updatedAt: event.updatedAt || new Date().toISOString(),
  };
  store.eventsById.set(record.id, record);
  if (record.trackingTokenHash) {
    store.tokenHashToEventId.set(record.trackingTokenHash, record.id);
  }
  if (record.telegramMessageId) {
    store.telegramMsgToEventId.set(String(record.telegramMessageId), record.id);
  }
  if (record.telegramChatId && !["resolved", "cancelled"].includes(String(record.status || "").toLowerCase())) {
    store.chatIdToLatestEventId.set(String(record.telegramChatId), record.id);
  }
  persistStoreToDisk(store);
  return record;
}

export function getMemorySosEventById(id) {
  if (!id) return null;
  const store = getStore();
  if (!store.eventsById.has(id) && !isTestRuntime()) {
    store._hydratedFromDisk = false;
    hydrateStoreFromDisk(store);
  }
  return store.eventsById.get(id) || null;
}

export function getMemorySosEventByToken(token) {
  if (!token) return null;
  const store = getStore();
  const hash = hashTrackingToken(token);
  let eventId = store.tokenHashToEventId.get(hash);
  if (!eventId && !isTestRuntime()) {
    store._hydratedFromDisk = false;
    hydrateStoreFromDisk(store);
    eventId = store.tokenHashToEventId.get(hash);
  }
  if (!eventId) return null;
  return store.eventsById.get(eventId) || null;
}

export function findMemorySosEventForTelegram({ replyToMessageId = null, chatId = null } = {}) {
  const store = getStore();
  if (!isTestRuntime()) {
    store._hydratedFromDisk = false;
    hydrateStoreFromDisk(store);
  }
  if (replyToMessageId) {
    const byMsgId = store.telegramMsgToEventId.get(String(replyToMessageId));
    if (byMsgId && store.eventsById.has(byMsgId)) {
      return store.eventsById.get(byMsgId);
    }
  }
  if (chatId) {
    const byChatId = store.chatIdToLatestEventId.get(String(chatId));
    if (byChatId && store.eventsById.has(byChatId)) {
      const ev = store.eventsById.get(byChatId);
      if (!["resolved", "cancelled"].includes(String(ev.status || "").toLowerCase())) {
        return ev;
      }
    }
  }
  const all = [...store.eventsById.values()]
    .filter((ev) => !["resolved", "cancelled"].includes(String(ev.status || "").toLowerCase()))
    .sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
  return all[0] || null;
}

export function saveMemoryResponderLocation(
  eventId,
  { latitude, longitude, accuracy = null, chatId = null, responderLabel = "Responder", isLive = true, updatedAt = null },
) {
  if (!eventId || !Number.isFinite(Number(latitude)) || !Number.isFinite(Number(longitude))) return null;
  const store = getStore();
  const entry = {
    eventId,
    chatId: chatId ? String(chatId) : null,
    responderLabel: responderLabel || "Responder",
    latitude: Number(latitude),
    longitude: Number(longitude),
    accuracy: Number.isFinite(Number(accuracy)) ? Number(accuracy) : null,
    isLive: Boolean(isLive),
    updatedAt: updatedAt || new Date().toISOString(),
  };
  store.responderLocationsByEventId.set(eventId, entry);
  persistStoreToDisk(store);
  return entry;
}

export function getMemoryResponderLocation(eventId) {
  if (!eventId) return null;
  const store = getStore();
  if (!store.responderLocationsByEventId.has(eventId) && !isTestRuntime()) {
    store._hydratedFromDisk = false;
    hydrateStoreFromDisk(store);
  }
  return store.responderLocationsByEventId.get(eventId) || null;
}

export function getLatestMemorySosEvent() {
  const store = getStore();
  if (!isTestRuntime()) {
    store._hydratedFromDisk = false;
    hydrateStoreFromDisk(store);
  }
  const all = [...store.eventsById.values()];
  if (all.length === 0) return null;
  const open = all
    .filter((ev) => !["resolved", "cancelled"].includes(String(ev.status || "").toLowerCase()))
    .sort((a, b) => new Date(b.updatedAt || b.createdAt || 0).getTime() - new Date(a.updatedAt || a.createdAt || 0).getTime());
  if (open[0]) return open[0];
  return all.sort(
    (a, b) => new Date(b.updatedAt || b.createdAt || 0).getTime() - new Date(a.updatedAt || a.createdAt || 0).getTime(),
  )[0];
}

export function clearMemorySosStoreForTests() {
  const store = getStore();
  store.eventsById.clear();
  store.tokenHashToEventId.clear();
  store.telegramMsgToEventId.clear();
  store.chatIdToLatestEventId.clear();
  store.responderLocationsByEventId.clear();
}
