import { NextResponse } from "next/server";
import {
  buildDigiLockerAuthorizeUrl,
  createDigiLockerOtpSession,
  createSignedOAuthState,
  generatePkcePair,
  getDigiLockerConfig,
  isDigiLockerLiveConfigured,
  issueDigiLockerAbhaCredential,
  validateDigiLockerIdentifier,
  verifyDigiLockerOtpAndIssueConsentToken,
} from "../../../../lib/abdm/digilocker";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

function parseCookies(request) {
  const header = request.headers.get("cookie") || "";
  const out = {};
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export async function GET(request) {
  const url = new URL(request.url);
  if (url.searchParams.get("consume") === "callback") {
    const cookies = parseCookies(request);
    const raw = cookies.digilocker_verified_result;
    let result = null;
    if (raw) {
      try {
        result = JSON.parse(raw);
      } catch {
        result = null;
      }
    }
    const response = NextResponse.json({ result }, { headers: NO_STORE });
    if (raw) {
      response.cookies.set("digilocker_verified_result", "", {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        maxAge: 0,
      });
    }
    return response;
  }

  const origin = url.origin;
  const cfg = getDigiLockerConfig(origin);
  const configured = isDigiLockerLiveConfigured();

  return NextResponse.json(
    {
      configured,
      mode: configured ? "digilocker-live-oauth" : "digilocker-sandbox-gateway",
      modeLabel: configured
        ? "DigiLocker / MeriPehchaan OAuth 2.0 (LIVE)"
        : "DigiLocker Sandbox Consent Mode",
      baseUrl: cfg.baseUrl,
      scopes: cfg.scopes,
      supportedMethods: ["mobile", "aadhaar", "abha"],
      checkedAt: new Date().toISOString(),
    },
    { headers: NO_STORE },
  );
}

export async function POST(request) {
  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON request body." }, { status: 400, headers: NO_STORE });
  }

  const action = String(body?.action || "").trim().toLowerCase();
  const origin = new URL(request.url).origin;

  if (action === "initiate_oauth") {
    if (!isDigiLockerLiveConfigured()) {
      return NextResponse.json(
        {
          mode: "digilocker-sandbox-gateway",
          liveOAuthConfigured: false,
          message: "Live MeriPehchaan client credentials are not configured; continuing with DigiLocker Sandbox Consent flow.",
        },
        { headers: NO_STORE },
      );
    }

    const { codeVerifier, codeChallenge } = generatePkcePair();
    const { token: stateToken } = createSignedOAuthState({
      codeVerifier,
      abhaIdentifier: body?.abhaIdentifier || "",
    });
    const authorizeUrl = buildDigiLockerAuthorizeUrl({
      origin,
      state: stateToken,
      codeChallenge,
    });

    const response = NextResponse.json(
      {
        mode: "digilocker-live-oauth",
        liveOAuthConfigured: true,
        authorizeUrl,
      },
      { headers: NO_STORE },
    );
    response.cookies.set("digilocker_oauth_state", stateToken, {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: 600,
    });
    return response;
  }

  if (action === "send_otp") {
    const idCheck = validateDigiLockerIdentifier(body?.method || "mobile", body?.identifier);
    if (!idCheck.ok) {
      return NextResponse.json({ error: idCheck.reason }, { status: 400, headers: NO_STORE });
    }

    const session = createDigiLockerOtpSession({
      method: idCheck.method,
      maskedIdentifier: idCheck.maskedIdentifier,
      resolvedAbhaNumber: idCheck.resolvedAbhaNumber,
      resolvedAbhaAddress: idCheck.resolvedAbhaAddress,
      securityPin: body?.securityPin,
    });

    if (!session.ok) {
      return NextResponse.json({ error: session.reason }, { status: 400, headers: NO_STORE });
    }

    return NextResponse.json(
      {
        stage: "otp_pending",
        mode: "digilocker-sandbox-gateway",
        txnId: session.txnId,
        method: idCheck.method,
        maskedIdentifier: session.maskedIdentifier,
        sessionToken: session.sessionToken,
        sandboxOtp: session.otpCode,
        expiresInSeconds: session.expiresInSeconds,
        message: `DigiLocker OTP sent to mobile registered with ${session.maskedIdentifier}.`,
      },
      { headers: NO_STORE },
    );
  }

  if (action === "verify_otp") {
    const result = verifyDigiLockerOtpAndIssueConsentToken({
      sessionToken: body?.sessionToken,
      otpCode: body?.otp,
    });

    if (!result.valid) {
      return NextResponse.json({ verified: false, error: result.reason }, { status: 400, headers: NO_STORE });
    }

    return NextResponse.json(
      {
        stage: "consent_pending",
        mode: "digilocker-sandbox-gateway",
        txnId: result.txnId,
        maskedIdentifier: result.maskedIdentifier,
        resolvedAbhaNumber: result.resolvedAbhaNumber,
        resolvedAbhaAddress: result.resolvedAbhaAddress,
        consentToken: result.consentToken,
        requestedDocuments: result.requestedDocuments,
      },
      { headers: NO_STORE },
    );
  }

  if (action === "authorize_consent") {
    const approvedDocs = Array.isArray(body?.approvedDocs)
      ? body.approvedDocs.map((d) => String(d).trim()).filter(Boolean)
      : ["ABHACARD", "ADHAR"];

    const issued = issueDigiLockerAbhaCredential({
      consentToken: body?.consentToken,
      decision: body?.decision || "allow",
      approvedDocs,
      customName: body?.citizenName || "",
    });

    if (!issued.ok) {
      return NextResponse.json({ verified: false, error: issued.reason }, { status: 400, headers: NO_STORE });
    }

    if (issued.denied) {
      return NextResponse.json(
        {
          verified: false,
          denied: true,
          txnId: issued.txnId,
          message: issued.message,
        },
        { headers: NO_STORE },
      );
    }

    return NextResponse.json(issued, { headers: NO_STORE });
  }

  return NextResponse.json(
    { error: "Unsupported DigiLocker action. Use initiate_oauth, send_otp, verify_otp, or authorize_consent." },
    { status: 400, headers: NO_STORE },
  );
}
