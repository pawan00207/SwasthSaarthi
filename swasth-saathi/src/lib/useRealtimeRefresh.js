"use client";

import { useEffect, useRef, useState } from "react";
import { ensureSupabaseBrowser, getSupabaseBrowser } from "./supabase/browser";

export function useRealtimeRefresh(topics, refresh, fallbackIntervalMs, { onEvent = null } = {}) {
  const [connected, setConnected] = useState(false);
  const connectedRef = useRef(false);
  const refreshRef = useRef(refresh);
  const onEventRef = useRef(onEvent);
  const topicKey = JSON.stringify(
    topics
      .filter(Boolean)
      .map((topic) => (typeof topic === "string" ? { name: topic, private: true } : topic))
      .sort((left, right) => left.name.localeCompare(right.name)),
  );

  useEffect(() => {
    refreshRef.current = refresh;
  }, [refresh]);

  useEffect(() => {
    onEventRef.current = onEvent;
  }, [onEvent]);

  useEffect(() => {
    let active = true;
    const statuses = new Map();
    const channels = [];
    let supabaseClient = getSupabaseBrowser();
    const topicList = JSON.parse(topicKey);
    let sseOpen = false;
    let eventSource = null;
    let refreshTimer = null;

    function updateConnection() {
      const supabaseAllSubscribed =
        topicList.length > 0 && topicList.every((topic) => statuses.get(topic.name) === true);
      const isConnected = topicList.length > 0 && (sseOpen || supabaseAllSubscribed);
      connectedRef.current = isConnected;
      setConnected(isConnected);
    }

    function triggerRefresh() {
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        if (!active) return;
        Promise.resolve(refreshRef.current()).catch(() => {
          // Polling/realtime errors are surfaced by individual feature UIs without flooding console
        });
      }, 60);
    }

    function dispatchIncomingEvent(evt) {
      if (typeof onEventRef.current === "function" && evt) {
        try {
          onEventRef.current(evt);
        } catch {
          // Ignore callback error
        }
      }
      triggerRefresh();
    }

    function subscribeSupabaseClient(sb) {
      if (!active || !sb || topicList.length === 0 || channels.length > 0) return;
      supabaseClient = sb;
      for (const topic of topicList) {
        statuses.set(topic.name, false);
        const channel = sb
          .channel(topic.name, { config: { private: topic.private } })
          .on("broadcast", { event: "*" }, (msg) => {
            if (!active) return;
            dispatchIncomingEvent({
              topic: topic.name,
              event: msg?.event || "update",
              payload: msg?.payload || {},
            });
          })
          .subscribe((status) => {
            if (!active) return;
            statuses.set(topic.name, status === "SUBSCRIBED");
            updateConnection();
            if (status === "SUBSCRIBED") triggerRefresh();
          });
        channels.push(channel);
      }
    }

    if (topicList.length > 0 && typeof window !== "undefined" && typeof EventSource !== "undefined") {
      const topicNames = topicList.map((topic) => topic.name).join(",");
      try {
        eventSource = new EventSource(`/api/realtime/stream?topics=${encodeURIComponent(topicNames)}`);
        eventSource.onopen = () => {
          if (!active) return;
          sseOpen = true;
          updateConnection();
        };
        eventSource.addEventListener("connected", () => {
          if (!active) return;
          sseOpen = true;
          updateConnection();
        });
        eventSource.addEventListener("update", (e) => {
          if (!active) return;
          sseOpen = true;
          updateConnection();
          let parsed = null;
          try {
            parsed = e?.data ? JSON.parse(e.data) : null;
          } catch {
            parsed = null;
          }
          dispatchIncomingEvent(parsed);
        });
        eventSource.onerror = () => {
          if (!active) return;
          if (eventSource?.readyState === EventSource.CLOSED) {
            sseOpen = false;
            updateConnection();
          }
        };
      } catch {
        sseOpen = false;
      }
    }

    if (topicList.length > 0) {
      if (supabaseClient) {
        subscribeSupabaseClient(supabaseClient);
      } else if (typeof window !== "undefined") {
        ensureSupabaseBrowser()
          .then((sb) => {
            subscribeSupabaseClient(sb);
          })
          .catch(() => {});
      }
    }

    const interval = topicList.length
      ? setInterval(() => {
          if (active && (!connectedRef.current || topicList.some((t) => t.name.startsWith("sos-")))) {
            triggerRefresh();
          }
        }, fallbackIntervalMs || 12000)
      : null;

    return () => {
      active = false;
      if (refreshTimer) clearTimeout(refreshTimer);
      if (interval) clearInterval(interval);
      if (eventSource) {
        try {
          eventSource.close();
        } catch {
          // Ignore close error
        }
      }
      connectedRef.current = false;
      setConnected(false);
      if (supabaseClient) {
        channels.forEach((channel) => {
          supabaseClient.removeChannel(channel).catch(() => {});
        });
      }
    };
  }, [topicKey, fallbackIntervalMs]);

  return connected;
}
