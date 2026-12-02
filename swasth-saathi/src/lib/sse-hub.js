function getRegistry() {
  if (!globalThis.__swasthSseRegistry) {
    globalThis.__swasthSseRegistry = new Map();
  }
  return globalThis.__swasthSseRegistry;
}

export function subscribeTopic(topic, listener) {
  const key = String(topic || "*").trim() || "*";
  const registry = getRegistry();
  let listeners = registry.get(key);
  if (!listeners) {
    listeners = new Set();
    registry.set(key, listeners);
  }
  listeners.add(listener);
  return () => {
    const current = registry.get(key);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      registry.delete(key);
    }
  };
}

export function emitTopicEvent(topic, event = "updated", payload = {}) {
  const registry = getRegistry();
  const cleanTopic = String(topic || "").trim();
  const message = {
    topic: cleanTopic,
    event: String(event || "updated"),
    payload: payload && typeof payload === "object" ? payload : { value: payload },
    emittedAt: new Date().toISOString(),
  };

  let delivered = 0;
  for (const key of [cleanTopic, "*"]) {
    const listeners = registry.get(key);
    if (!listeners) continue;
    for (const listener of [...listeners]) {
      try {
        listener(message);
        delivered += 1;
      } catch {
        listeners.delete(listener);
      }
    }
  }
  return delivered;
}

export function getSseTopicSubscriberCount(topic = null) {
  const registry = getRegistry();
  if (topic) {
    return registry.get(String(topic))?.size || 0;
  }
  let total = 0;
  for (const set of registry.values()) {
    total += set.size;
  }
  return total;
}
