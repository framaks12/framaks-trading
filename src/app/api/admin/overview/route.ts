import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { AuthError, logAudit, requireAdmin } from "@/lib/auth";
import { derivManager } from "@/lib/deriv/manager";
import { getClientIp, jsonError, sanitizeText, verifyCsrfOrigin } from "@/lib/security";
import { Prisma, Severity, TicketStatus, UserRole, UserStatus } from "@prisma/client";

// SECURITY INVARIANT: Admin endpoints NEVER query or expose DerivConnection credentials/tokens
// or allow administrators to execute trades on behalf of users.

export async function GET(req: NextRequest) {
  try {
    await requireAdmin(req);

    const [
      totalUsers,
      activeUsers,
      suspendedUsers,
      connectedCount,
      demoTradesCount,
      realTradesCount,
      activeStrategiesCount,
      openTicketsCount,
      users,
      auditLogs,
      failedLogins,
      tickets,
      announcements,
      settings,
    ] = await Promise.all([
      prisma.user.count(),
      prisma.user.count({ where: { status: UserStatus.ACTIVE } }),
      prisma.user.count({ where: { status: UserStatus.SUSPENDED } }),
      prisma.derivConnection.count({ where: { status: "CONNECTED" } }),
      prisma.contractRecord.count({ where: { accountType: "DEMO" } }),
      prisma.contractRecord.count({ where: { accountType: "REAL" } }),
      prisma.automatedStrategy.count({ where: { isActive: true } }),
      prisma.supportTicket.count({ where: { status: { in: ["OPEN", "IN_PROGRESS"] } } }),
      prisma.user.findMany({
        select: {
          id: true,
          email: true,
          role: true,
          status: true,
          emailVerifiedAt: true,
          lastLoginAt: true,
          createdAt: true,
          profile: { select: { fullName: true, country: true } },
          _count: {
            select: {
              derivAccounts: true,
              contracts: true,
              strategies: true,
            },
          },
        },
        orderBy: { createdAt: "desc" },
        take: 100,
      }),
      prisma.auditLog.findMany({
        orderBy: { createdAt: "desc" },
        take: 60,
        include: { user: { select: { email: true } } },
      }),
      prisma.loginActivity.findMany({
        where: { success: false },
        orderBy: { createdAt: "desc" },
        take: 30,
      }),
      prisma.supportTicket.findMany({
        orderBy: { createdAt: "desc" },
        take: 50,
        include: { user: { select: { email: true } } },
      }),
      prisma.announcement.findMany({
        orderBy: { publishedAt: "desc" },
        take: 25,
      }),
      prisma.platformSetting.findMany(),
    ]);

    return NextResponse.json({
      analytics: {
        totalUsers,
        activeUsers,
        suspendedUsers,
        connectedDerivProfiles: connectedCount,
        demoTradesCount,
        realTradesCount,
        activeStrategiesCount,
        openTicketsCount,
      },
      health: {
        database: "ok",
        uptimeSec: Math.floor(process.uptime()),
        memoryMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
        deriv: derivManager.getHealthSnapshot(),
      },
      users,
      auditLogs,
      securityEvents: failedLogins,
      tickets,
      announcements,
      settings,
    });
  } catch (err) {
    if (err instanceof AuthError) return jsonError(err.message, err.status);
    return jsonError("Failed to load administrator dashboard", 500);
  }
}

const adminActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("update_user"),
    userId: z.string(),
    status: z.enum(["ACTIVE", "SUSPENDED"]).optional(),
    role: z.enum(["USER", "ADMIN"]).optional(),
  }),
  z.object({
    action: z.literal("create_announcement"),
    title: z.string().min(3).max(140),
    body: z.string().min(5).max(1500),
    severity: z.enum(["INFO", "SUCCESS", "WARNING", "ERROR"]).default("INFO"),
  }),
  z.object({
    action: z.literal("toggle_announcement"),
    id: z.string(),
    isActive: z.boolean(),
  }),
  z.object({
    action: z.literal("reply_ticket"),
    ticketId: z.string(),
    status: z.enum(["OPEN", "IN_PROGRESS", "RESOLVED", "CLOSED"]),
    adminReply: z.string().min(2).max(2000),
  }),
  z.object({
    action: z.literal("update_setting"),
    key: z.string().min(2).max(80),
    valueJson: z.record(z.unknown()),
  }),
]);

export async function POST(req: NextRequest) {
  if (!verifyCsrfOrigin(req)) return jsonError("Invalid origin", 403);
  try {
    const admin = await requireAdmin(req);
    const ip = getClientIp(req);
    const body = await req.json();
    const parsed = adminActionSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError(parsed.error.issues[0]?.message || "Invalid admin action", 400);
    }

    const d = parsed.data;

    if (d.action === "update_user") {
      if (d.userId === admin.id) {
        return jsonError("You cannot suspend or demote your own admin account", 400);
      }
      const target = await prisma.user.findUnique({ where: { id: d.userId } });
      if (!target) return jsonError("User not found", 404);
      if (target.role === UserRole.SUPER_ADMIN && admin.role !== UserRole.SUPER_ADMIN) {
        return jsonError("Insufficient privileges to modify a Super Admin", 403);
      }

      await prisma.user.update({
        where: { id: d.userId },
        data: {
          ...(d.status ? { status: d.status as UserStatus } : {}),
          ...(d.role ? { role: d.role as UserRole } : {}),
        },
      });
      if (d.status === "SUSPENDED") {
        await prisma.session.updateMany({
          where: { userId: d.userId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        await prisma.automatedStrategy.updateMany({
          where: { userId: d.userId, isActive: true },
          data: { isActive: false },
        });
      }

      await logAudit({
        userId: admin.id,
        actorRole: admin.role,
        action: "ADMIN_UPDATE_USER",
        resource: "User",
        resourceId: d.userId,
        ipAddress: ip,
        details: { status: d.status, role: d.role },
      });
      return NextResponse.json({ ok: true });
    }

    if (d.action === "create_announcement") {
      const created = await prisma.announcement.create({
        data: {
          title: sanitizeText(d.title, 140),
          body: sanitizeText(d.body, 1500),
          severity: d.severity as Severity,
          isActive: true,
        },
      });
      await logAudit({
        userId: admin.id,
        actorRole: admin.role,
        action: "ADMIN_CREATE_ANNOUNCEMENT",
        resource: "Announcement",
        resourceId: created.id,
        ipAddress: ip,
      });
      return NextResponse.json({ ok: true, announcement: created }, { status: 201 });
    }

    if (d.action === "toggle_announcement") {
      await prisma.announcement.update({
        where: { id: d.id },
        data: { isActive: d.isActive },
      });
      return NextResponse.json({ ok: true });
    }

    if (d.action === "reply_ticket") {
      await prisma.supportTicket.update({
        where: { id: d.ticketId },
        data: {
          status: d.status as TicketStatus,
          adminReply: sanitizeText(d.adminReply, 2000),
          resolvedById: admin.id,
        },
      });
      await logAudit({
        userId: admin.id,
        actorRole: admin.role,
        action: "ADMIN_REPLY_TICKET",
        resource: "SupportTicket",
        resourceId: d.ticketId,
        ipAddress: ip,
        details: { status: d.status },
      });
      return NextResponse.json({ ok: true });
    }

    if (d.action === "update_setting") {
      await prisma.platformSetting.upsert({
        where: { key: d.key },
        create: {
          key: d.key,
          valueJson: d.valueJson as Prisma.InputJsonValue,
          updatedById: admin.id,
        },
        update: {
          valueJson: d.valueJson as Prisma.InputJsonValue,
          updatedById: admin.id,
        },
      });
      await logAudit({
        userId: admin.id,
        actorRole: admin.role,
        action: "ADMIN_UPDATE_SETTING",
        resource: "PlatformSetting",
        resourceId: d.key,
        ipAddress: ip,
        details: d.valueJson,
      });
      return NextResponse.json({ ok: true });
    }

    return jsonError("Unknown action", 400);
  } catch (err) {
    if (err instanceof AuthError) return jsonError(err.message, err.status);
    return jsonError("Admin action failed", 500);
  }
}
