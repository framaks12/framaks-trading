import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { AuthError, createNotification, logAudit, requireUser } from "@/lib/auth";
import { derivManager } from "@/lib/deriv/manager";
import { resetDerivDemoBalance } from "@/lib/deriv/rest";
import { getClientIp, jsonError, verifyCsrfOrigin } from "@/lib/security";
import { AccountType, NotificationCategory, Severity } from "@prisma/client";

export async function GET(req: NextRequest) {
  try {
    const user = await requireUser(req);
    const refresh = req.nextUrl.searchParams.get("refresh") === "1";

    if (refresh) {
      const conn = await prisma.derivConnection.findFirst({
        where: { userId: user.id, status: "CONNECTED" },
      });
      if (conn) {
        await derivManager.syncUserAccountsFromRest(user.id, conn.id);
      }
    }

    const accounts = await prisma.derivAccount.findMany({
      where: { userId: user.id },
      orderBy: [{ accountType: "asc" }, { derivAccountId: "asc" }],
    });

    return NextResponse.json({
      accounts: accounts.map((a) => ({
        id: a.id,
        derivAccountId: a.derivAccountId,
        accountType: a.accountType,
        currency: a.currency,
        balance: Number(a.balance),
        status: a.status,
        group: a.group,
        isActive: a.isActive,
        lastSyncedAt: a.lastSyncedAt,
      })),
    });
  } catch (err) {
    if (err instanceof AuthError) return jsonError(err.message, err.status);
    return jsonError((err as Error).message || "Failed to load Deriv accounts", 500);
  }
}

const actionSchema = z.object({
  action: z.enum(["switch", "refresh", "reset_demo"]),
  derivAccountId: z.string().min(2).max(64).optional(),
});

export async function POST(req: NextRequest) {
  if (!verifyCsrfOrigin(req)) return jsonError("Invalid origin", 403);
  try {
    const user = await requireUser(req);
    const body = await req.json();
    const parsed = actionSchema.safeParse(body);
    if (!parsed.success) return jsonError("Invalid account action", 400);

    const { action, derivAccountId } = parsed.data;

    if (action === "refresh") {
      const conn = await prisma.derivConnection.findFirst({
        where: { userId: user.id, status: "CONNECTED" },
      });
      if (!conn) return jsonError("No connected Deriv account found", 404);
      const accounts = await derivManager.syncUserAccountsFromRest(user.id, conn.id);
      return NextResponse.json({
        accounts: accounts.map((a) => ({
          id: a.id,
          derivAccountId: a.derivAccountId,
          accountType: a.accountType,
          currency: a.currency,
          balance: Number(a.balance),
          status: a.status,
          isActive: a.isActive,
          lastSyncedAt: a.lastSyncedAt,
        })),
      });
    }

    if (action === "switch") {
      if (!derivAccountId) return jsonError("derivAccountId is required", 400);
      const target = await prisma.derivAccount.findUnique({
        where: { userId_derivAccountId: { userId: user.id, derivAccountId } },
      });
      if (!target) return jsonError("Target Deriv account not found", 404);

      await prisma.$transaction([
        prisma.derivAccount.updateMany({
          where: { userId: user.id },
          data: { isActive: false },
        }),
        prisma.derivAccount.update({
          where: { id: target.id },
          data: { isActive: true },
        }),
      ]);

      // Fetch fresh balance via live Deriv WS for the newly active account
      let liveBalance = Number(target.balance);
      try {
        const b = await derivManager.getBalance(user.id, target.derivAccountId);
        liveBalance = Number(b.balance);
      } catch {}

      await logAudit({
        userId: user.id,
        actorRole: user.role,
        action: "DERIV_ACCOUNT_SWITCHED",
        resource: "DerivAccount",
        resourceId: target.derivAccountId,
        ipAddress: getClientIp(req),
        details: { accountType: target.accountType },
      });

      return NextResponse.json({
        ok: true,
        activeAccount: {
          id: target.id,
          derivAccountId: target.derivAccountId,
          accountType: target.accountType,
          currency: target.currency,
          balance: liveBalance,
          status: target.status,
        },
      });
    }

    if (action === "reset_demo") {
      if (!derivAccountId) return jsonError("derivAccountId is required", 400);
      const { creds, account } = await derivManager.getDecryptedCredentialsForAccount(
        user.id,
        derivAccountId
      );
      if (account.accountType !== AccountType.DEMO) {
        return jsonError(
          "Balance reset is strictly restricted to DEMO accounts",
          400,
          "NOT_DEMO_ACCOUNT"
        );
      }
      const res = await resetDerivDemoBalance(creds, derivAccountId);
      const refreshed = await derivManager.getBalance(user.id, derivAccountId);

      await createNotification({
        userId: user.id,
        category: NotificationCategory.ACCOUNT,
        severity: Severity.INFO,
        title: "Demo Balance Reset",
        message: `Demo account ${derivAccountId} balance reset to ${refreshed.balance} ${refreshed.currency}.`,
      });

      return NextResponse.json({
        ok: true,
        balance: refreshed.balance,
        currency: refreshed.currency,
        raw: res,
      });
    }

    return jsonError("Unsupported action", 400);
  } catch (err) {
    if (err instanceof AuthError) return jsonError(err.message, err.status);
    return jsonError((err as Error).message || "Account operation failed", 500);
  }
}
