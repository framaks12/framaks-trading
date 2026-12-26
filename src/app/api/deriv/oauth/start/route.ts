import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { AuthError, requireUser } from "@/lib/auth";
import { generatePkcePair } from "@/lib/crypto";
import { buildDerivOAuthUrl } from "@/lib/deriv/rest";
import { jsonError } from "@/lib/security";

export async function GET(req: NextRequest) {
  try {
    const user = await requireUser(req);
    const clientId = process.env.DERIV_OAUTH_CLIENT_ID;
    if (!clientId) {
      return jsonError(
        "Deriv OAuth 2.0 Client ID is not configured on this server. Set DERIV_OAUTH_CLIENT_ID in environment variables or connect using a Deriv Personal Access Token (PAT).",
        400,
        "OAUTH_NOT_CONFIGURED"
      );
    }

    const appUrl =
      process.env.APP_URL ||
      process.env.NEXT_PUBLIC_APP_URL ||
      `${req.nextUrl.protocol}//${req.nextUrl.host}`;
    const redirectUri =
      process.env.DERIV_OAUTH_REDIRECT_URI ||
      `${appUrl}/api/deriv/oauth/callback`;
    const scopes = process.env.DERIV_OAUTH_SCOPES || "trade account_manage";
    const prompt =
      req.nextUrl.searchParams.get("prompt") === "registration"
        ? "registration"
        : undefined;

    const { codeVerifier, codeChallenge, state } = generatePkcePair();

    await prisma.oAuthState.create({
      data: {
        userId: user.id,
        state,
        codeVerifier,
        redirectUri,
        expiresAt: new Date(Date.now() + 10 * 60 * 1000),
      },
    });

    const authUrl = buildDerivOAuthUrl({
      clientId,
      redirectUri,
      scopes,
      state,
      codeChallenge,
      prompt,
    });

    return NextResponse.redirect(authUrl);
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.redirect(new URL("/login", req.url));
    }
    return jsonError("Failed to initiate Deriv OAuth flow", 500);
  }
}
