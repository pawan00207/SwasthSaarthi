function getState() {
  if (!globalThis.__swasthLoggerState) {
    globalThis.__swasthLoggerState = {
      onceKeys: new Set(),
      throttled: new Map(),
    };
  }
  return globalThis.__swasthLoggerState;
}

export function warnOnce(key, ...args) {
  const state = getState();
  if (state.onceKeys.has(key)) return;
  state.onceKeys.add(key);
  console.warn(...args);
}

export function errorOnce(key, ...args) {
  const state = getState();
  if (state.onceKeys.has(key)) return;
  state.onceKeys.add(key);
  console.error(...args);
}

export function warnThrottled(key, intervalMs = 300_000, ...args) {
  const state = getState();
  const now = Date.now();
  const last = state.throttled.get(key) || 0;
  if (now - last < intervalMs) return;
  state.throttled.set(key, now);
  console.warn(...args);
}
