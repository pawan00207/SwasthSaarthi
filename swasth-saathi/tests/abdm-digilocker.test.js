import { afterEach, describe, expect, it } from "vitest";
import {
  buildDigiLockerAuthorizeUrl,
  createDigiLockerOtpSession,
  createSignedOAuthState,
  generatePkcePair,
  isDigiLockerLiveConfigured,
  issueDigiLockerAbhaCredential,
  validateDigiLockerIdentifier,
  verifyDigiLockerOtpAndIssueConsentToken,
  verifySignedOAuthState,
} from "../src/lib/abdm/digilocker";
import { GET as getDigiLocker, POST as postDigiLocker } from "../src/app/api/abdm/digilocker/route";

const ORIG_ENV = {
  DIGILOCKER_CLIENT_ID: process.env.DIGILOCKER_CLIENT_ID,
  DIGILOCKER_CLIENT_SECRET: process.env.DIGILOCKER_CLIENT_SECRET,
  DIGILOCKER_REDIRECT_URI: process.env.DIGILOCKER_REDIRECT_URI,
};

afterEach(() => {
  for (const [key, val] of Object.entries(ORIG_ENV)) {
    if (val === undefined) delete process.env[key];
    else process.env[key] = val;
  }
});

describe("DigiLocker PKCE OAuth & ABHA Consent Verification", () => {
  it("generates S256 PKCE pairs, verifies signed OAuth state, and builds authorize URL", () => {
    process.env.DIGILOCKER_CLIENT_ID = "dl_client_test";
    process.env.DIGILOCKER_CLIENT_SECRET = "dl_secret_test";
    process.env.DIGILOCKER_REDIRECT_URI = "https://example.test/api/abdm/digilocker/callback";

    expect(isDigiLockerLiveConfigured()).toBe(true);
    const pkce = generatePkcePair();
    expect(pkce.method).toBe("S256");
    expect(pkce.codeVerifier.length).toBeGreaterThanOrEqual(40);
    expect(pkce.codeChallenge.length).toBeGreaterThanOrEqual(40);

    const { token } = createSignedOAuthState({
      codeVerifier: pkce.codeVerifier,
      abhaIdentifier: "aarav.sharma@abdm",
    });
    const verified = verifySignedOAuthState(token);
    expect(verified.valid).toBe(true);
    expect(verified.codeVerifier).toBe(pkce.codeVerifier);

    const tampered = `${token.slice(0, -4)}xxxx`;
    expect(verifySignedOAuthState(tampered).valid).toBe(false);

    const authorizeUrl = buildDigiLockerAuthorizeUrl({
      origin: "https://example.test",
      state: token,
      codeChallenge: pkce.codeChallenge,
    });
    const parsed = new URL(authorizeUrl);
    expect(parsed.pathname).toBe("/public/oauth2/1/authorize");
    expect(parsed.searchParams.get("client_id")).toBe("dl_client_test");
    expect(parsed.searchParams.get("code_challenge_method")).toBe("S256");
    expect(parsed.searchParams.get("state")).toBe(token);
  });

  it("validates mobile, Verhoeff Aadhaar, and ABHA identifiers while masking raw PII", () => {
    expect(validateDigiLockerIdentifier("mobile", "9876543210").maskedIdentifier).toBe("+91-XXXXXX3210");
    expect(validateDigiLockerIdentifier("mobile", "12345").ok).toBe(false);

    const aadhaarOk = validateDigiLockerIdentifier("aadhaar", "234123412346");
    expect(aadhaarOk.ok).toBe(true);
    expect(aadhaarOk.maskedIdentifier).toBe("XXXX-XXXX-2346");
    expect(JSON.stringify(aadhaarOk)).not.toContain("234123412346");

    expect(validateDigiLockerIdentifier("aadhaar", "234123412345").ok).toBe(false);

    const abhaOk = validateDigiLockerIdentifier("abha", "meera.sen@abdm");
    expect(abhaOk.ok).toBe(true);
    expect(abhaOk.resolvedAbhaAddress).toBe("meera.sen@abdm");
  });

  it("completes OTP -> Citizen Consent -> Issued ABHA Credential flow and rejects wrong OTP", () => {
    const idCheck = validateDigiLockerIdentifier("aadhaar", "234123412346");
    const session = createDigiLockerOtpSession({
      method: idCheck.method,
      maskedIdentifier: idCheck.maskedIdentifier,
      resolvedAbhaNumber: idCheck.resolvedAbhaNumber,
      resolvedAbhaAddress: idCheck.resolvedAbhaAddress,
      securityPin: "654321",
    });
    expect(session.ok).toBe(true);
    expect(session.otpCode).toMatch(/^\d{6}$/);

    const badOtp = verifyDigiLockerOtpAndIssueConsentToken({
      sessionToken: session.sessionToken,
      otpCode: "000000",
    });
    expect(badOtp.valid).toBe(false);

    const goodOtp = verifyDigiLockerOtpAndIssueConsentToken({
      sessionToken: session.sessionToken,
      otpCode: session.otpCode,
    });
    expect(goodOtp.valid).toBe(true);
    expect(goodOtp.requestedDocuments.map((d) => d.doctype)).toContain("ABHACARD");

    const denied = issueDigiLockerAbhaCredential({
      consentToken: goodOtp.consentToken,
      decision: "deny",
    });
    expect(denied.ok).toBe(true);
    expect(denied.denied).toBe(true);

    const issued = issueDigiLockerAbhaCredential({
      consentToken: goodOtp.consentToken,
      decision: "allow",
      approvedDocs: ["ABHACARD", "ADHAR"],
    });
    expect(issued.ok).toBe(true);
    expect(issued.verified).toBe(true);
    expect(issued.profile.verificationStatus).toBe("DIGILOCKER_VERIFIED");
    expect(issued.digilockerUri).toContain("in.gov.abdm-ABHACARD-");
    expect(issued.signatureDigest).toMatch(/^[a-f0-9]{32}$/);
    expect(JSON.stringify(issued)).not.toContain("234123412346");
  });

  it("handles GET and multi-step POST /api/abdm/digilocker requests", async () => {
    delete process.env.DIGILOCKER_CLIENT_ID;
    delete process.env.DIGILOCKER_CLIENT_SECRET;

    const statusRes = await getDigiLocker(new Request("http://localhost:3000/api/abdm/digilocker"));
    expect(statusRes.status).toBe(200);
    const statusJson = await statusRes.json();
    expect(statusJson.mode).toBe("digilocker-sandbox-gateway");

    const sendOtpRes = await postDigiLocker(
      new Request("http://localhost:3000/api/abdm/digilocker", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "send_otp",
          method: "mobile",
          identifier: "9876543210",
          securityPin: "112233",
        }),
      }),
    );
    expect(sendOtpRes.status).toBe(200);
    const otpBody = await sendOtpRes.json();
    expect(otpBody.stage).toBe("otp_pending");

    const verifyRes = await postDigiLocker(
      new Request("http://localhost:3000/api/abdm/digilocker", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "verify_otp",
          sessionToken: otpBody.sessionToken,
          otp: otpBody.sandboxOtp,
        }),
      }),
    );
    expect(verifyRes.status).toBe(200);
    const consentBody = await verifyRes.json();
    expect(consentBody.stage).toBe("consent_pending");

    const allowRes = await postDigiLocker(
      new Request("http://localhost:3000/api/abdm/digilocker", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "authorize_consent",
          consentToken: consentBody.consentToken,
          decision: "allow",
          approvedDocs: ["ABHACARD", "ADHAR"],
          citizenName: "Priya Nair",
        }),
      }),
    );
    expect(allowRes.status).toBe(200);
    const finalBody = await allowRes.json();
    expect(finalBody.verified).toBe(true);
    expect(finalBody.profile.name).toBe("Priya Nair");
    expect(finalBody.profile.verificationStatus).toBe("DIGILOCKER_VERIFIED");
  });
});
