import { NextResponse } from "next/server";
import {
  exchangeDigiLockerOAuthCode,
  verifySignedOAuthState,
} from "../../../../../lib/abdm/digilocker";

export const dynamic = "force-dynamic";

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
  const origin = url.origin;
  const code = url.searchParams.get("code") || "";
  const stateParam = url.searchParams.get("state") || "";
  const oauthError = url.searchParams.get("error") || "";

  if (oauthError) {
    const redirect = NextResponse.redirect(`${origin}/abdm?digilocker=denied`);
    redirect.cookies.set("digilocker_oauth_state", "", { httpOnly: true, path: "/", maxAge: 0 });
    return redirect;
  }

  const cookies = parseCookies(request);
  const stateCookie = cookies.digilocker_oauth_state || "";
  if (!code || !stateParam || stateParam !== stateCookie) {
    const redirect = NextResponse.redirect(`${origin}/abdm?digilocker=error`);
    redirect.cookies.set("digilocker_oauth_state", "", { httpOnly: true, path: "/", maxAge: 0 });
    return redirect;
  }

  const verifiedState = verifySignedOAuthState(stateParam);
  if (!verifiedState.valid) {
    const redirect = NextResponse.redirect(`${origin}/abdm?digilocker=expired`);
    redirect.cookies.set("digilocker_oauth_state", "", { httpOnly: true, path: "/", maxAge: 0 });
    return redirect;
  }

  try {
    const result = await exchangeDigiLockerOAuthCode({
      code,
      codeVerifier: verifiedState.codeVerifier,
      origin,
    });
    const redirect = NextResponse.redirect(`${origin}/abdm?digilocker=verified`);
    redirect.cookies.set("digilocker_oauth_state", "", { httpOnly: true, path: "/", maxAge: 0 });
    redirect.cookies.set("digilocker_verified_result", JSON.stringify(result), {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: 180,
    });
    return redirect;
  } catch {
    const redirect = NextResponse.redirect(`${origin}/abdm?digilocker=error`);
    redirect.cookies.set("digilocker_oauth_state", "", { httpOnly: true, path: "/", maxAge: 0 });
    return redirect;
  }
}
