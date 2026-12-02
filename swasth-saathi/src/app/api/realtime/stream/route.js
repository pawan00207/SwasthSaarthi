import { subscribeTopic } from "../../../../lib/sse-hub";

export const dynamic = "force-dynamic";

export async function GET(request) {
  const url = new URL(request.url);
  const rawTopics = url.searchParams.get("topics") || "*";
  const topics = [...new Set(
    rawTopics
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
      .slice(0, 20),
  )];
  if (topics.length === 0) topics.push("*");

  const encoder = new TextEncoder();
  let cleanup = () => {};

  const stream = new ReadableStream({
    start(controller) {
      let closed = false;
      const safeEnqueue = (chunk) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          closed = true;
          cleanup();
        }
      };

      safeEnqueue(`event: connected\ndata: ${JSON.stringify({ ok: true, topics, connectedAt: new Date().toISOString() })}\n\n`);

      const unsubscribers = topics.map((topic) =>
        subscribeTopic(topic, (msg) => {
          safeEnqueue(`event: update\ndata: ${JSON.stringify(msg)}\n\n`);
        }),
      );

      const keepAlive = setInterval(() => {
        safeEnqueue(`: keepalive ${Date.now()}\n\n`);
      }, 20_000);

      cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(keepAlive);
        for (const unsub of unsubscribers) {
          try {
            unsub();
          } catch {
            // Ignore
          }
        }
      };

      request.signal?.addEventListener("abort", cleanup, { once: true });
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
