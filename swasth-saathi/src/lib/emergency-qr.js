export const EMERGENCY_SUMMARY_STORAGE_KEY = "swasth_emergency_abha_summary";
export const LINKED_ABHA_STORAGE_KEY = "swasth_linked_abha_profile";

export const BLOOD_GROUP_OPTIONS = [
  "O+",
  "O-",
  "A+",
  "A-",
  "B+",
  "B-",
  "AB+",
  "AB-",
  "Unknown",
];

function toBase64UrlUtf8(str) {
  const bytes = new TextEncoder().encode(str);
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes)
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
  }
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64UrlUtf8(encoded) {
  const base64 = String(encoded || "").replace(/-/g, "+").replace(/_/g, "/");
  const padLength = (4 - (base64.length % 4)) % 4;
  const padded = base64 + "=".repeat(padLength);
  if (typeof Buffer !== "undefined") {
    return new TextDecoder().decode(Buffer.from(padded, "base64"));
  }
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

export function sanitizeEmergencyHealthSummary(input) {
  const src = input && typeof input === "object" ? input : {};
  const cleanStr = (val, max = 140) =>
    String(val || "").replace(/\s+/g, " ").trim().slice(0, max);

  const bgRaw = cleanStr(src.bloodGroup, 16);
  const bloodGroup = BLOOD_GROUP_OPTIONS.includes(bgRaw) ? bgRaw : (bgRaw || "Unknown");

  return {
    fullName: cleanStr(src.fullName || src.name, 100),
    bloodGroup,
    abhaAddress: cleanStr(src.abhaAddress, 100),
    abhaNumber: cleanStr(src.abhaNumber, 32),
    allergies: cleanStr(src.allergies, 220),
    conditions: cleanStr(src.conditions, 220),
    medications: cleanStr(src.medications || src.medicines, 260),
    emergencyContactName: cleanStr(src.emergencyContactName, 80),
    emergencyContactPhone: cleanStr(src.emergencyContactPhone, 30),
    updatedAt: cleanStr(src.updatedAt, 40) || new Date().toISOString(),
  };
}

export function encodeEmergencySummaryPayload(summary) {
  const clean = sanitizeEmergencyHealthSummary(summary);
  const compact = {
    v: 1,
    n: clean.fullName,
    bg: clean.bloodGroup,
    aa: clean.abhaAddress,
    an: clean.abhaNumber,
    al: clean.allergies,
    c: clean.conditions,
    m: clean.medications,
    ecn: clean.emergencyContactName,
    ecp: clean.emergencyContactPhone,
    ts: clean.updatedAt,
  };
  return toBase64UrlUtf8(JSON.stringify(compact));
}

export function decodeEmergencySummaryPayload(encoded) {
  if (!encoded || typeof encoded !== "string") return null;
  try {
    const raw = fromBase64UrlUtf8(encoded.trim());
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    return sanitizeEmergencyHealthSummary({
      fullName: parsed.n || parsed.fullName,
      bloodGroup: parsed.bg || parsed.bloodGroup,
      abhaAddress: parsed.aa || parsed.abhaAddress,
      abhaNumber: parsed.an || parsed.abhaNumber,
      allergies: parsed.al || parsed.allergies,
      conditions: parsed.c || parsed.conditions,
      medications: parsed.m || parsed.medications,
      emergencyContactName: parsed.ecn || parsed.emergencyContactName,
      emergencyContactPhone: parsed.ecp || parsed.emergencyContactPhone,
      updatedAt: parsed.ts || parsed.updatedAt,
    });
  } catch {
    return null;
  }
}

export function buildEmergencyQrUrl(summary, origin = "") {
  const encoded = encodeEmergencySummaryPayload(summary);
  const cleanOrigin = String(origin || "").replace(/\/+$/, "");
  return `${cleanOrigin}/e/summary?d=${encodeURIComponent(encoded)}`;
}
