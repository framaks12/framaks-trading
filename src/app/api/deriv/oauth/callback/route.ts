import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { encryptSecret } from "@/lib/crypto";
import { exchangeDerivOAuthCode } from "@/lib/deriv/rest";
import { derivManager } from "@/lib/deriv/manager";
import { createNotification, logAudit } from "@/lib/auth";
import { DerivAuthMethod, NotificationCategory, Severity } from "@prisma/client";

export async function GET(req: NextRequest) {
  const baseRedirect = new URL("/accounts", req.url);
  const error = req.nextUrl.searchParams.get("error");
  if (error) {
    baseRedirect.searchParams.set(
      "oauth_error",
      req.nextUrl.searchParams.get("error_description") || error
    );
    return NextResponse.redirect(baseRedirect);
  }

  const code = req.nextUrl.searchParams.get("code");
  const state = req.nextUrl.searchParams.get("state");
  const clientId = process.env.DERIV_OAUTH_CLIENT_ID;

  if (!code || !state || !clientId) {
    baseRedirect.searchParams.set("oauth_error", "Missing OAuth callback parameters");
    return NextResponse.redirect(baseRedirect);
  }

  const saved = await prisma.oAuthState.findUnique({ where: { state } });
  if (!saved || saved.usedAt || saved.expiresAt < new Date()) {
    baseRedirect.searchParams.set(
      "oauth_error",
      "OAuth state mismatch or expired (possible CSRF)"
    );
    return NextResponse.redirect(baseRedirect);
  }

  // Mark state single-use immediately
  await prisma.oAuthState.update({
    where: { id: saved.id },
    data: { usedAt: new Date() },
  });

  try {
    const tokenResp = await exchangeDerivOAuthCode({
      clientId,
      code,
      codeVerifier: saved.codeVerifier,
      redirectUri: saved.redirectUri,
    });

    const encToken = encryptSecret(tokenResp.access_token);
    const expiresAt = new Date(Date.now() + tokenResp.expires_in * 1000);

    derivManager.disconnectUserConnections(saved.userId);
    await prisma.derivConnection.deleteMany({
      where: { userId: saved.userId, authMethod: DerivAuthMethod.OAUTH },
    });

    const conn = await prisma.derivConnection.create({
      data: {
        userId: saved.userId,
        authMethod: DerivAuthMethod.OAUTH,
        encryptedToken: encToken.ciphertext,
        tokenIv: encToken.iv,
        tokenAuthTag: encToken.authTag,
        scopes: process.env.DERIV_OAUTH_SCOPES || "trade account_manage",
        expiresAt,
        status: "CONNECTED",
        lastVerifiedAt: new Date(),
      },
    });

    const accounts = await derivManager.syncUserAccountsFromRest(
      saved.userId,
      conn.id
    );

    await logAudit({
      userId: saved.userId,
      action: "DERIV_OAUTH_CONNECTED",
      resource: "DerivConnection",
      resourceId: conn.id,
      details: { accountCount: accounts.length, expiresAt: expiresAt.toISOString() },
    });

    await createNotification({
      userId: saved.userId,
      category: NotificationCategory.ACCOUNT,
      severity: Severity.SUCCESS,
      title: "Deriv OAuth 2.0 Connected",
      message: `Authorized ${accounts.length} Deriv account(s) via OAuth 2.0 PKCE.`,
    });

    baseRedirect.searchParams.set("connected", "oauth");
    return NextResponse.redirect(baseRedirect);
  } catch (err) {
    baseRedirect.searchParams.set(
      "oauth_error",
      (err as Error).message || "OAuth token exchange failed"
    );
    return NextResponse.redirect(baseRedirect);
  }
}
