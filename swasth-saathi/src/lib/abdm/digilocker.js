import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import {
  isValidAadhaarNumber,
  maskAadhaar,
  normalizeAadhaarDigits,
} from "./verification";

const DEFAULT_DIGILOCKER_BASE = "https://digilocker.meripehchaan.gov.in";

function getSigningKey() {
  if (!globalThis.__swasthDigiLockerEphemeralKey) {
    globalThis.__swasthDigiLockerEphemeralKey = randomBytes(32).toString("hex");
  }
  return (
    process.env.DIGILOCKER_CLIENT_SECRET
    || process.env.ABDM_CLIENT_SECRET
    || process.env.SUPABASE_SECRET_KEY
    || process.env.RAZORPAY_KEY_SECRET
    || globalThis.__swasthDigiLockerEphemeralKey
  );
}

export function getDigiLockerConfig(origin = "") {
  const baseUrl = (process.env.DIGILOCKER_BASE_URL || DEFAULT_DIGILOCKER_BASE).replace(/\/$/, "");
  const clientId = (process.env.DIGILOCKER_CLIENT_ID || "").trim();
  const clientSecret = (process.env.DIGILOCKER_CLIENT_SECRET || "").trim();
  const redirectUri = (
    process.env.DIGILOCKER_REDIRECT_URI
    || (origin ? `${origin.replace(/\/$/, "")}/api/abdm/digilocker/callback` : "")
  ).trim();

  return {
    baseUrl,
    clientId,
    clientSecret,
    redirectUri,
    scopes: ["openid", "profile", "issued_documents"],
  };
}

export function isDigiLockerLiveConfigured() {
  const cfg = getDigiLockerConfig();
  return Boolean(cfg.clientId && cfg.clientSecret);
}

export function generatePkcePair() {
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
  return { codeVerifier, codeChallenge, method: "S256" };
}

function signPayload(payloadObj) {
  const key = getSigningKey();
  const payload = Buffer.from(JSON.stringify(payloadObj), "utf8").toString("base64url");
  const sig = createHmac("sha256", key).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

function verifySignedPayload(token, invalidReason = "Verification session is invalid or tampered.") {
  if (typeof token !== "string" || !token.includes(".")) {
    return { valid: false, reason: invalidReason };
  }
  const parts = token.split(".");
  if (parts.length !== 2) {
    return { valid: false, reason: invalidReason };
  }
  const [payload, sig] = parts;
  const key = getSigningKey();
  const expectedSig = createHmac("sha256", key).update(payload).digest("base64url");
  const sigBuf = Buffer.from(sig || "", "utf8");
  const expBuf = Buffer.from(expectedSig, "utf8");
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
    return { valid: false, reason: invalidReason };
  }

  let data;
  try {
    data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return { valid: false, reason: "Verification session payload is corrupted." };
  }

  if (!data?.expiresAt || Date.now() > Number(data.expiresAt)) {
    return { valid: false, reason: "DigiLocker session expired. Please restart verification." };
  }

  return { valid: true, data };
}

export function createSignedOAuthState({ codeVerifier, abhaIdentifier = "", ttlMs = 10 * 60_000 }) {
  const nonce = randomBytes(16).toString("hex");
  return {
    nonce,
    token: signPayload({
      kind: "dl_oauth_state",
      nonce,
      codeVerifier,
      abhaIdentifier: String(abhaIdentifier || "").trim().slice(0, 100),
      expiresAt: Date.now() + ttlMs,
    }),
  };
}

export function verifySignedOAuthState(token) {
  const check = verifySignedPayload(token, "DigiLocker OAuth state signature mismatch.");
  if (!check.valid || check.data?.kind !== "dl_oauth_state") {
    return { valid: false, reason: check.reason || "Invalid DigiLocker OAuth state." };
  }
  return { valid: true, ...check.data };
}

export function buildDigiLockerAuthorizeUrl({ origin, state, codeChallenge }) {
  const cfg = getDigiLockerConfig(origin);
  const url = new URL(`${cfg.baseUrl}/public/oauth2/1/authorize`);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", cfg.clientId);
  url.searchParams.set("redirect_uri", cfg.redirectUri);
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("acr", "aadhaar");
  url.searchParams.set("scope", cfg.scopes.join(" "));
  return url.toString();
}

export function validateDigiLockerIdentifier(method, rawIdentifier) {
  const cleanMethod = String(method || "").trim().toLowerCase();
  const raw = String(rawIdentifier || "").trim();

  if (cleanMethod === "aadhaar") {
    const digits = normalizeAadhaarDigits(raw);
    if (!isValidAadhaarNumber(digits)) {
      return { ok: false, reason: "Enter a valid 12-digit Aadhaar number (Verhoeff checksum check)." };
    }
    return {
      ok: true,
      method: "aadhaar",
      maskedIdentifier: maskAadhaar(digits),
      normalizedKey: digits.slice(-4),
      resolvedAbhaNumber: "91-4821-7734-9012",
      resolvedAbhaAddress: "aarav.sharma@abdm",
    };
  }

  if (cleanMethod === "mobile") {
    const digits = raw.replace(/[^\d]/g, "").replace(/^91(?=\d{10}$)/, "");
    if (!/^[6-9]\d{9}$/.test(digits)) {
      return { ok: false, reason: "Enter a valid 10-digit Indian mobile number linked to DigiLocker." };
    }
    return {
      ok: true,
      method: "mobile",
      maskedIdentifier: `+91-XXXXXX${digits.slice(-4)}`,
      normalizedKey: digits.slice(-4),
      resolvedAbhaNumber: "91-4821-7734-9012",
      resolvedAbhaAddress: "aarav.sharma@abdm",
    };
  }

  if (cleanMethod === "abha") {
    const cleanAbhaDigits = raw.replace(/[\s-]/g, "");
    const is14Digit = /^\d{14}$/.test(cleanAbhaDigits);
    const isAbhaAddr = /^[a-zA-Z0-9._-]{3,60}@(abdm|sbx|ndhm)$/i.test(raw);
    if (!is14Digit && !isAbhaAddr) {
      return {
        ok: false,
        reason: "Enter a valid 14-digit ABHA Number or ABHA Address (e.g. aarav.sharma@abdm).",
      };
    }
    const formattedAbha = is14Digit
      ? `${cleanAbhaDigits.slice(0, 2)}-${cleanAbhaDigits.slice(2, 6)}-${cleanAbhaDigits.slice(6, 10)}-${cleanAbhaDigits.slice(10, 14)}`
      : "91-4821-7734-9012";
    const resolvedAddr = isAbhaAddr ? raw.toLowerCase() : "aarav.sharma@abdm";
    return {
      ok: true,
      method: "abha",
      maskedIdentifier: is14Digit ? `XX-XXXX-XXXX-${cleanAbhaDigits.slice(-4)}` : resolvedAddr,
      normalizedKey: is14Digit ? cleanAbhaDigits.slice(-4) : resolvedAddr,
      resolvedAbhaNumber: formattedAbha,
      resolvedAbhaAddress: resolvedAddr,
    };
  }

  return { ok: false, reason: "Choose mobile, aadhaar, or abha login method." };
}

export function createDigiLockerOtpSession({
  method,
  maskedIdentifier,
  resolvedAbhaNumber,
  resolvedAbhaAddress,
  securityPin,
  ttlMs = 10 * 60_000,
}) {
  const cleanPin = String(securityPin || "").trim();
  if (!/^\d{6}$/.test(cleanPin)) {
    return { ok: false, reason: "Enter your 6-digit DigiLocker Security PIN." };
  }

  const txnId = `DL-TXN-${randomBytes(6).toString("hex").toUpperCase()}`;
  const otpCode = String(randomInt(100000, 1000000));
  const key = getSigningKey();
  const otpDigest = createHmac("sha256", key).update(`${txnId}:${otpCode}`).digest("hex");
  const pinDigest = createHmac("sha256", key).update(`${txnId}:${cleanPin}`).digest("hex").slice(0, 16);

  const sessionToken = signPayload({
    kind: "dl_otp_session",
    txnId,
    method,
    maskedIdentifier,
    resolvedAbhaNumber,
    resolvedAbhaAddress,
    otpDigest,
    pinDigest,
    expiresAt: Date.now() + ttlMs,
  });

  return {
    ok: true,
    txnId,
    otpCode,
    sessionToken,
    maskedIdentifier,
    expiresInSeconds: Math.floor(ttlMs / 1000),
  };
}

export function verifyDigiLockerOtpAndIssueConsentToken({
  sessionToken,
  otpCode,
  ttlMs = 10 * 60_000,
}) {
  const cleanOtp = String(otpCode || "").trim();
  if (!/^\d{6}$/.test(cleanOtp)) {
    return { valid: false, reason: "Enter a valid 6-digit DigiLocker OTP." };
  }

  const check = verifySignedPayload(sessionToken, "DigiLocker OTP session signature is invalid.");
  if (!check.valid || check.data?.kind !== "dl_otp_session") {
    return { valid: false, reason: check.reason || "Invalid DigiLocker OTP session." };
  }

  const { txnId, otpDigest, method, maskedIdentifier, resolvedAbhaNumber, resolvedAbhaAddress } = check.data;
  const key = getSigningKey();
  const submittedDigest = createHmac("sha256", key).update(`${txnId}:${cleanOtp}`).digest("hex");
  const subBuf = Buffer.from(submittedDigest, "hex");
  const targetBuf = Buffer.from(otpDigest || "", "hex");
  if (subBuf.length !== targetBuf.length || !timingSafeEqual(subBuf, targetBuf)) {
    return { valid: false, reason: "Incorrect DigiLocker OTP entered." };
  }

  const consentToken = signPayload({
    kind: "dl_consent_grant",
    txnId,
    method,
    maskedIdentifier,
    resolvedAbhaNumber,
    resolvedAbhaAddress,
    expiresAt: Date.now() + ttlMs,
  });

  return {
    valid: true,
    txnId,
    method,
    maskedIdentifier,
    resolvedAbhaNumber,
    resolvedAbhaAddress,
    consentToken,
    requestedDocuments: [
      {
        doctype: "ABHACARD",
        uri: `in.gov.abdm-ABHACARD-${txnId.slice(-6)}`,
        title: "Ayushman Bharat Health Account (ABHA) Card",
        issuer: "National Health Authority (NHA)",
        scopes: ["ABHA Number & Address", "Verified Demographics"],
      },
      {
        doctype: "ADHAR",
        uri: `in.gov.uidai-ADHAR-${txnId.slice(-6)}`,
        title: "Aadhaar e-KYC Demographics (Masked)",
        issuer: "Unique Identification Authority of India (UIDAI)",
        scopes: ["Name", "Year of Birth", "Gender", "District / State"],
      },
    ],
  };
}

function buildVerificationSeal(credentialCore) {
  const key = getSigningKey();
  return createHmac("sha256", key).update(JSON.stringify(credentialCore)).digest("hex").slice(0, 32);
}

export function issueDigiLockerAbhaCredential({
  consentToken,
  decision = "allow",
  approvedDocs = ["ABHACARD", "ADHAR"],
  customName = "",
}) {
  const check = verifySignedPayload(consentToken, "DigiLocker consent token is invalid.");
  if (!check.valid || check.data?.kind !== "dl_consent_grant") {
    return { ok: false, reason: check.reason || "Invalid consent session." };
  }

  if (String(decision).toLowerCase() !== "allow") {
    return {
      ok: true,
      denied: true,
      txnId: check.data.txnId,
      message: "Citizen denied document sharing consent on DigiLocker.",
    };
  }

  const { txnId, method, maskedIdentifier, resolvedAbhaNumber, resolvedAbhaAddress } = check.data;
  const now = new Date();
  const issuedAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + 24 * 60 * 60_000).toISOString();
  const displayName = String(customName || "").trim() || deriveNameFromAbhaAddress(resolvedAbhaAddress);
  const referenceId = `DL-ABHA-${txnId.slice(-6)}-${now.getTime().toString(36).toUpperCase()}`;
  const digilockerUri = `in.gov.abdm-ABHACARD-${txnId.slice(-8)}`;

  const credentialCore = {
    referenceId,
    digilockerUri,
    abhaNumber: resolvedAbhaNumber,
    abhaAddress: resolvedAbhaAddress,
    name: displayName,
    maskedIdentifier,
    method,
    issuedAt,
  };
  const signatureDigest = buildVerificationSeal(credentialCore);

  return {
    ok: true,
    denied: false,
    verified: true,
    mode: "digilocker-sandbox-gateway",
    modeLabel: "DigiLocker Sandbox Consent Mode",
    txnId,
    referenceId,
    digilockerUri,
    issuer: "National Health Authority (NHA) via DigiLocker / MeriPehchaan",
    kycLevel: "DIGILOCKER_EKYC_VERIFIED",
    approvedDocuments: approvedDocs.length ? approvedDocs : ["ABHACARD"],
    maskedIdentifier,
    loginMethod: method,
    signatureDigest,
    issuedAt,
    expiresAt,
    profile: {
      abhaNumber: resolvedAbhaNumber,
      abhaAddress: resolvedAbhaAddress,
      name: displayName,
      gender: "M",
      yearOfBirth: "1994",
      stateName: "Delhi",
      districtName: "New Delhi",
      kycVerified: true,
      verificationStatus: "DIGILOCKER_VERIFIED",
      verificationSource: "DigiLocker · MeriPehchaan",
      digilockerUri,
      lastVerifiedAt: issuedAt,
    },
    issuedDocument: {
      schema: "in.gov.abdm.abha.v3",
      uri: digilockerUri,
      issuer: "National Health Authority (NHA)",
      holderName: displayName,
      abhaNumber: resolvedAbhaNumber,
      abhaAddress: resolvedAbhaAddress,
      kycStatus: "VERIFIED_BY_DIGILOCKER",
      maskedIdentifier,
      issuedAt,
      expiresAt,
      hmacSha256Seal: signatureDigest,
    },
  };
}

export async function exchangeDigiLockerOAuthCode({ code, codeVerifier, origin }) {
  const cfg = getDigiLockerConfig(origin);
  if (!cfg.clientId || !cfg.clientSecret) {
    throw new Error("DigiLocker OAuth client credentials are not configured.");
  }

  const params = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: cfg.redirectUri,
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    code_verifier: codeVerifier,
  });

  const tokenRes = await fetch(`${cfg.baseUrl}/public/oauth2/2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: params.toString(),
    cache: "no-store",
    signal: AbortSignal.timeout(8000),
  });
  if (!tokenRes.ok) {
    throw new Error(`DigiLocker token exchange failed (${tokenRes.status}).`);
  }
  const tokenData = await tokenRes.json();
  const accessToken = tokenData?.access_token;
  if (!accessToken) {
    throw new Error("DigiLocker did not return an access token.");
  }

  const [userRes, docsRes] = await Promise.all([
    fetch(`${cfg.baseUrl}/public/oauth2/1/user`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    }),
    fetch(`${cfg.baseUrl}/public/oauth2/2/files/issued`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    }).catch(() => null),
  ]);

  const user = userRes.ok ? await userRes.json().catch(() => ({})) : {};
  const docsPayload = docsRes?.ok ? await docsRes.json().catch(() => ({})) : {};
  const issuedItems = Array.isArray(docsPayload?.items) ? docsPayload.items : [];
  const abhaDoc = issuedItems.find((doc) => /abha|nha|health/i.test(`${doc?.doctype || ""} ${doc?.name || ""}`)) || issuedItems[0];

  const issuedAt = new Date().toISOString();
  const referenceId = `DL-LIVE-${randomBytes(4).toString("hex").toUpperCase()}`;
  const digilockerUri = abhaDoc?.uri || `in.gov.abdm-ABHACARD-${referenceId}`;
  const displayName = user?.name || "Verified Citizen";
  const resolvedAbhaAddress = tokenData?.abha_address || user?.abhaAddress || `${displayName.toLowerCase().replace(/[^a-z0-9]+/g, ".")}@abdm`;
  const resolvedAbhaNumber = tokenData?.abha_number || user?.abhaNumber || "Verified via DigiLocker";

  const signatureDigest = buildVerificationSeal({
    referenceId,
    digilockerUri,
    abhaAddress: resolvedAbhaAddress,
    issuedAt,
  });

  return {
    ok: true,
    verified: true,
    mode: "digilocker-live-oauth",
    modeLabel: "DigiLocker / MeriPehchaan Live OAuth",
    referenceId,
    digilockerUri,
    issuer: abhaDoc?.issuer || "National Health Authority (NHA) via DigiLocker",
    kycLevel: "DIGILOCKER_OAUTH_VERIFIED",
    approvedDocuments: issuedItems.map((d) => d.doctype || d.name).filter(Boolean),
    maskedIdentifier: user?.digilockerid ? `DL-${String(user.digilockerid).slice(-6)}` : "MeriPehchaan OAuth",
    loginMethod: "oauth2-pkce",
    signatureDigest,
    issuedAt,
    expiresAt: new Date(Date.now() + 24 * 60 * 60_000).toISOString(),
    profile: {
      abhaNumber: resolvedAbhaNumber,
      abhaAddress: resolvedAbhaAddress,
      name: displayName,
      gender: user?.gender || "U",
      yearOfBirth: user?.dob ? String(user.dob).slice(-4) : "",
      stateName: user?.state || "India",
      districtName: user?.city || "Verified",
      kycVerified: true,
      verificationStatus: "DIGILOCKER_VERIFIED",
      verificationSource: "DigiLocker · MeriPehchaan Live OAuth",
      digilockerUri,
      lastVerifiedAt: issuedAt,
    },
    issuedDocument: {
      schema: "in.gov.abdm.abha.v3",
      uri: digilockerUri,
      issuer: abhaDoc?.issuer || "National Health Authority (NHA)",
      holderName: displayName,
      abhaNumber: resolvedAbhaNumber,
      abhaAddress: resolvedAbhaAddress,
      kycStatus: "VERIFIED_BY_DIGILOCKER_OAUTH",
      issuedAt,
      hmacSha256Seal: signatureDigest,
    },
  };
}

function deriveNameFromAbhaAddress(abhaAddress) {
  const local = String(abhaAddress || "").split("@")[0].trim();
  if (!local || local === "aarav.sharma") return "Aarav Sharma";
  return local
    .split(/[._-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(" ");
}
