import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { AuthError, logAudit, requireUser } from "@/lib/auth";
import { hashPassword, verifyPassword } from "@/lib/crypto";
import { getClientIp, jsonError, verifyCsrfOrigin } from "@/lib/security";

export async function GET(req: NextRequest) {
  try {
    const user = await requireUser(req);
    const [sessions, loginActivity, tickets] = await Promise.all([
      prisma.session.findMany({
        where: { userId: user.id, revokedAt: null, expiresAt: { gt: new Date() } },
        select: {
          id: true,
          ipAddress: true,
          userAgent: true,
          createdAt: true,
          expiresAt: true,
        },
        orderBy: { createdAt: "desc" },
      }),
      prisma.loginActivity.findMany({
        where: { userId: user.id },
        orderBy: { createdAt: "desc" },
        take: 20,
      }),
      prisma.supportTicket.findMany({
        where: { userId: user.id },
        orderBy: { createdAt: "desc" },
        take: 20,
      }),
    ]);

    return NextResponse.json({
      profile: user.profile,
      preferences: user.preferences,
      currentSessionId: user.sessionId,
      sessions,
      loginActivity,
      tickets,
    });
  } catch (err) {
    if (err instanceof AuthError) return jsonError(err.message, err.status);
    return jsonError("Failed to fetch profile", 500);
  }
}

const patchSchema = z.object({
  action: z
    .enum(["update_profile", "update_preferences", "change_password", "revoke_session"])
    .default("update_profile"),
  fullName: z.string().min(2).max(100).optional(),
  phone: z.string().max(40).optional().nullable(),
  country: z.string().max(80).optional().nullable(),
  timezone: z.string().max(64).optional(),
  bio: z.string().max(500).optional().nullable(),
  theme: z.enum(["DARK", "LIGHT"]).optional(),
  defaultSymbol: z.string().max(30).optional(),
  defaultTimeframe: z.number().int().optional(),
  defaultStake: z.number().positive().max(100000).optional(),
  confirmRealTrades: z.boolean().optional(),
  confirmDemoTrades: z.boolean().optional(),
  emailNotifications: z.boolean().optional(),
  soundAlerts: z.boolean().optional(),
  currentPassword: z.string().optional(),
  newPassword: z.string().min(8).max(128).optional(),
  sessionIdToRevoke: z.string().optional(),
});

export async function PATCH(req: NextRequest) {
  if (!verifyCsrfOrigin(req)) return jsonError("Invalid origin", 403);
  try {
    const user = await requireUser(req);
    const body = await req.json();
    const parsed = patchSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError(parsed.error.issues[0]?.message || "Invalid data", 400);
    }
    const d = parsed.data;
    const ip = getClientIp(req);

    if (d.action === "update_profile") {
      const profile = await prisma.userProfile.upsert({
        where: { userId: user.id },
        create: {
          userId: user.id,
          fullName: d.fullName || user.email.split("@")[0],
          phone: d.phone ?? null,
          country: d.country ?? null,
          timezone: d.timezone || "UTC",
          bio: d.bio ?? null,
        },
        update: {
          ...(d.fullName ? { fullName: d.fullName } : {}),
          ...(d.phone !== undefined ? { phone: d.phone } : {}),
          ...(d.country !== undefined ? { country: d.country } : {}),
          ...(d.timezone ? { timezone: d.timezone } : {}),
          ...(d.bio !== undefined ? { bio: d.bio } : {}),
        },
      });
      return NextResponse.json({ profile });
    }

    if (d.action === "update_preferences") {
      const preferences = await prisma.tradingPreference.upsert({
        where: { userId: user.id },
        create: {
          userId: user.id,
          theme: d.theme || "DARK",
          defaultSymbol: d.defaultSymbol || "1HZ100V",
          defaultTimeframe: d.defaultTimeframe || 60,
          defaultStake: d.defaultStake || 1,
          confirmRealTrades: d.confirmRealTrades ?? true,
          confirmDemoTrades: d.confirmDemoTrades ?? true,
          emailNotifications: d.emailNotifications ?? false,
          soundAlerts: d.soundAlerts ?? true,
        },
        update: {
          ...(d.theme ? { theme: d.theme } : {}),
          ...(d.defaultSymbol ? { defaultSymbol: d.defaultSymbol } : {}),
          ...(d.defaultTimeframe ? { defaultTimeframe: d.defaultTimeframe } : {}),
          ...(d.defaultStake ? { defaultStake: d.defaultStake } : {}),
          ...(d.confirmRealTrades !== undefined
            ? { confirmRealTrades: d.confirmRealTrades }
            : {}),
          ...(d.confirmDemoTrades !== undefined
            ? { confirmDemoTrades: d.confirmDemoTrades }
            : {}),
          ...(d.emailNotifications !== undefined
            ? { emailNotifications: d.emailNotifications }
            : {}),
          ...(d.soundAlerts !== undefined ? { soundAlerts: d.soundAlerts } : {}),
        },
      });
      return NextResponse.json({ preferences });
    }

    if (d.action === "change_password") {
      if (!d.currentPassword || !d.newPassword) {
        return jsonError("Current and new password are required", 400);
      }
      const dbUser = await prisma.user.findUnique({ where: { id: user.id } });
      if (!dbUser || !verifyPassword(d.currentPassword, dbUser.passwordHash)) {
        return jsonError("Current password is incorrect", 400);
      }
      await prisma.user.update({
        where: { id: user.id },
        data: { passwordHash: hashPassword(d.newPassword) },
      });
      await logAudit({
        userId: user.id,
        actorRole: user.role,
        action: "PASSWORD_CHANGED",
        resource: "User",
        resourceId: user.id,
        ipAddress: ip,
      });
      return NextResponse.json({ ok: true, message: "Password updated successfully." });
    }

    if (d.action === "revoke_session" && d.sessionIdToRevoke) {
      await prisma.session.updateMany({
        where: { id: d.sessionIdToRevoke, userId: user.id },
        data: { revokedAt: new Date() },
      });
      await logAudit({
        userId: user.id,
        actorRole: user.role,
        action: "SESSION_REVOKED",
        resource: "Session",
        resourceId: d.sessionIdToRevoke,
        ipAddress: ip,
      });
      return NextResponse.json({ ok: true });
    }

    return jsonError("Unsupported action", 400);
  } catch (err) {
    if (err instanceof AuthError) return jsonError(err.message, err.status);
    return jsonError("Failed to update user settings", 500);
  }
}
