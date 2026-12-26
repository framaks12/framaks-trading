import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { AuthError, createNotification, logAudit, requireUser } from "@/lib/auth";
import { encryptSecret } from "@/lib/crypto";
import { getDerivAccounts, DerivApiError } from "@/lib/deriv/rest";
import { derivManager } from "@/lib/deriv/manager";
import { checkRateLimit, getClientIp, jsonError, verifyCsrfOrigin } from "@/lib/security";
import { DerivAuthMethod, NotificationCategory, Severity } from "@prisma/client";

const connectSchema = z.object({
  token: z.string().min(8, "Valid Deriv API token is required").max(1024),
  appId: z.string().min(1, "Deriv App ID is required for PAT authentication").max(64),
  scopes: z.string().max(200).optional(),
});

export async function POST(req: NextRequest) {
  if (!verifyCsrfOrigin(req)) return jsonError("Invalid origin", 403);
  try {
    const user = await requireUser(req);
    const ip = getClientIp(req);
    const rl = checkRateLimit(`deriv:connect:${user.id}`, 10, 15 * 60 * 1000);
    if (!rl.allowed) {
      return jsonError(`Rate limit exceeded. Retry in ${rl.retryAfterSec}s.`, 429);
    }

    const body = await req.json();
    const parsed = connectSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError(parsed.error.issues[0]?.message || "Invalid credentials", 400);
    }

    const token = parsed.data.token.trim();
    const appId = parsed.data.appId.trim();

    // Verify credentials live against official Deriv REST API BEFORE persisting
    let restAccounts;
    try {
      restAccounts = await getDerivAccounts({
        authMethod: "PAT",
        token,
        appId,
      });
    } catch (err) {
      const msg =
        err instanceof DerivApiError
          ? err.message
          : "Unable to verify credentials with Deriv API";
      return jsonError(`Deriv verification failed: ${msg}`, 401, "DERIV_AUTH_FAILED");
    }

    if (restAccounts.length === 0) {
      return jsonError(
        "Deriv token verified, but no Options trading accounts were found on this Deriv profile.",
        400,
        "NO_DERIV_ACCOUNTS"
      );
    }

    const encToken = encryptSecret(token);
    const encAppId = encryptSecret(appId);

    // Replace existing PAT connection cleanly
    derivManager.disconnectUserConnections(user.id);
    await prisma.derivConnection.deleteMany({
      where: { userId: user.id, authMethod: DerivAuthMethod.PAT },
    });

    const connection = await prisma.derivConnection.create({
      data: {
        userId: user.id,
        authMethod: DerivAuthMethod.PAT,
        encryptedToken: encToken.ciphertext,
        tokenIv: encToken.iv,
        tokenAuthTag: encToken.authTag,
        encryptedAppId: encAppId.ciphertext,
        appIdIv: encAppId.iv,
        appIdAuthTag: encAppId.authTag,
        scopes: parsed.data.scopes || "trade account_manage",
        status: "CONNECTED",
        lastVerifiedAt: new Date(),
      },
    });

    const accounts = await derivManager.syncUserAccountsFromRest(
      user.id,
      connection.id
    );

    await logAudit({
      userId: user.id,
      actorRole: user.role,
      action: "DERIV_CONNECTED",
      resource: "DerivConnection",
      resourceId: connection.id,
      ipAddress: ip,
      details: {
        authMethod: "PAT",
        accountCount: accounts.length,
        accountTypes: accounts.map((a) => a.accountType),
      },
    });

    await createNotification({
      userId: user.id,
      category: NotificationCategory.ACCOUNT,
      severity: Severity.SUCCESS,
      title: "Deriv Account Connected",
      message: `Connected ${accounts.length} Deriv account(s) via encrypted PAT credentials.`,
    });

    return NextResponse.json({
      ok: true,
      connectionId: connection.id,
      accounts: accounts.map((a) => ({
        id: a.id,
        derivAccountId: a.derivAccountId,
        accountType: a.accountType,
        currency: a.currency,
        balance: Number(a.balance),
        status: a.status,
        isActive: a.isActive,
      })),
    });
  } catch (err) {
    if (err instanceof AuthError) return jsonError(err.message, err.status);
    console.error("[deriv/connect] error:", err);
    return jsonError("Failed to connect Deriv account", 500);
  }
}

export async function DELETE(req: NextRequest) {
  if (!verifyCsrfOrigin(req)) return jsonError("Invalid origin", 403);
  try {
    const user = await requireUser(req);
    const ip = getClientIp(req);

    // Halt all active strategies and close WS connections before revoking tokens
    await prisma.automatedStrategy.updateMany({
      where: { userId: user.id, isActive: true },
      data: { isActive: false },
    });

    derivManager.disconnectUserConnections(user.id);

    await prisma.derivConnection.deleteMany({
      where: { userId: user.id },
    });

    await logAudit({
      userId: user.id,
      actorRole: user.role,
      action: "DERIV_DISCONNECTED",
      resource: "DerivConnection",
      ipAddress: ip,
    });

    await createNotification({
      userId: user.id,
      category: NotificationCategory.ACCOUNT,
      severity: Severity.WARNING,
      title: "Deriv Account Disconnected",
      message:
        "Your Deriv authorization credentials have been wiped and all automated strategies were stopped.",
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof AuthError) return jsonError(err.message, err.status);
    return jsonError("Failed to disconnect Deriv account", 500);
  }
}
