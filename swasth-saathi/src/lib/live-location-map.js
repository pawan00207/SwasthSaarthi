export function formatRelativeTrackerAge(iso, nowMs = Date.now()) {
  if (!iso) return "just now";
  const ts = new Date(iso).getTime();
  if (!Number.isFinite(ts)) return "just now";
  const sec = Math.max(0, Math.round((nowMs - ts) / 1000));
  if (sec < 5) return "just now";
  if (sec < 60) return `${sec} sec ago`;
  return `${Math.round(sec / 60)} min ago`;
}

export function normalizeTrackerCoordinate(latRaw, lngRaw) {
  const lat = Number(latRaw);
  const lng = Number(lngRaw);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { lat, lng };
}

export function reconcileLiveTrackingDelta(current, evt) {
  if (!current || !evt) return current;
  const eventName = String(evt.event || "");
  const payload = evt.payload || {};
  const nowIso = payload.updatedAt || new Date().toISOString();

  if (eventName === "patient_location") {
    const coords = normalizeTrackerCoordinate(payload.lat ?? payload.latitude, payload.lng ?? payload.longitude);
    if (!coords) return current;
    return {
      ...current,
      latitude: coords.lat,
      longitude: coords.lng,
      locationAccuracy:
        payload.accuracy != null && Number.isFinite(Number(payload.accuracy))
          ? Number(payload.accuracy)
          : current.locationAccuracy,
      locationUpdatedAt: nowIso,
      updatedAt: nowIso,
    };
  }

  if (eventName === "responder_location") {
    const coords = normalizeTrackerCoordinate(payload.latitude ?? payload.lat, payload.longitude ?? payload.lng);
    if (!coords) return current;
    return {
      ...current,
      responderLocation: {
        ...(current.responderLocation || {}),
        eventId: current.eventId,
        latitude: coords.lat,
        longitude: coords.lng,
        responderLabel: payload.responderLabel || current.responderLocation?.responderLabel || "Responder Live",
        isLive: payload.isLive !== false,
        updatedAt: nowIso,
      },
      updatedAt: nowIso,
    };
  }

  if (eventName === "updated" && payload.status) {
    return {
      ...current,
      status: String(payload.status),
      updatedAt: nowIso,
    };
  }

  return current;
}

export function buildSupabasePostgresFilters(eventId) {
  const id = String(eventId || "").trim();
  if (!id || id.startsWith("SOS-LIVE-")) return null;
  return {
    sosEventFilter: `id=eq.${id}`,
    responderLocationFilter: `event_id=eq.${id}`,
  };
}
