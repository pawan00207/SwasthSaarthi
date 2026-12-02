import { getSupabaseAdmin } from "./supabase/server";
import { emitTopicEvent } from "./sse-hub";
import { warnOnce } from "./logger";

export async function publishRealtime(topic, event, payload, { private: isPrivate = true } = {}) {
  // Always deliver immediately to connected local SSE clients in live runtime
  if (!process.env.VITEST) {
    try {
      emitTopicEvent(topic, event, payload);
    } catch {
      // Ignore SSE emission failures
    }
  }

  let supabase;
  let channel;
  try {
    supabase = getSupabaseAdmin();
    if (!supabase) return false;
    channel = supabase.channel(topic, { config: { private: isPrivate } });
    const result =
      typeof channel.httpSend === "function"
        ? await channel.httpSend(event, payload ?? {})
        : await channel.send({ type: "broadcast", event, payload });
    const ok = result === "ok" || result?.success === true;
    if (!ok) {
      warnOnce(`rt-fail:${topic}`, `Supabase Realtime HTTP broadcast skipped (${String(result)}); SSE delivery active.`);
      return false;
    }
    return true;
  } catch (error) {
    warnOnce(`rt-err:${topic}`, "Supabase Realtime broadcast skipped (SSE active):", error?.name || "provider error");
    return false;
  } finally {
    if (supabase && channel) {
      try {
        await supabase.removeChannel(channel);
      } catch {
        // Ignore cleanup noise
      }
    }
  }
}
