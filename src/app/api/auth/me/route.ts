import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { derivManager } from "@/lib/deriv/manager";

export async function GET(req: NextRequest) {
  const user = await getCurrentUser(req);
  if (!user) {
    return NextResponse.json({ authenticated: false, user: null }, { status: 200 });
  }

  const [connections, accounts, unreadNotifications, activeStrategiesCount, announcements, riskSetting] =
    await Promise.all([
      prisma.derivConnection.findMany({
        where: { userId: user.id },
        select: {
          id: true,
          authMethod: true,
          scopes: true,
          expiresAt: true,
          status: true,
          lastVerifiedAt: true,
          lastError: true,
          createdAt: true,
        },
        orderBy: { createdAt: "desc" },
      }),
      prisma.derivAccount.findMany({
        where: { userId: user.id },
        orderBy: [{ accountType: "asc" }, { derivAccountId: "asc" }],
      }),
      prisma.notification.count({
        where: { userId: user.id, readAt: null },
      }),
      prisma.automatedStrategy.count({
        where: { userId: user.id, isActive: true },
      }),
      prisma.announcement.findMany({
        where: {
          isActive: true,
          OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
        },
        orderBy: { publishedAt: "desc" },
        take: 5,
      }),
      prisma.platformSetting.findUnique({ where: { key: "risk_disclosure" } }),
    ]);

  const activeAccount =
    accounts.find((a) => a.isActive) || accounts[0] || null;

  return NextResponse.json({
    authenticated: true,
    user: {
      id: user.id,
      email: user.email,
      role: user.role,
      status: user.status,
      emailVerifiedAt: user.emailVerifiedAt,
      lastLoginAt: user.lastLoginAt,
      createdAt: user.createdAt,
      profile: user.profile,
      preferences: user.preferences,
    },
    deriv: {
      oauthConfigured: Boolean(process.env.DERIV_OAUTH_CLIENT_ID),
      connections,
      accounts: accounts.map((a) => ({
        id: a.id,
        connectionId: a.connectionId,
        derivAccountId: a.derivAccountId,
        accountType: a.accountType,
        currency: a.currency,
        balance: Number(a.balance),
        status: a.status,
        group: a.group,
        isActive: a.isActive,
        lastSyncedAt: a.lastSyncedAt,
      })),
      activeAccount: activeAccount
        ? {
            id: activeAccount.id,
            derivAccountId: activeAccount.derivAccountId,
            accountType: activeAccount.accountType,
            currency: activeAccount.currency,
            balance: Number(activeAccount.balance),
            status: activeAccount.status,
            lastSyncedAt: activeAccount.lastSyncedAt,
          }
        : null,
    },
    unreadNotifications,
    activeStrategiesCount,
    announcements,
    riskDisclosure:
      (riskSetting?.valueJson as { text?: string } | undefined)?.text ||
      "Framaks Trading is an independent third-party platform powered by the official Deriv API. Trading involves substantial risk of loss.",
    health: derivManager.getHealthSnapshot(),
  });
}
