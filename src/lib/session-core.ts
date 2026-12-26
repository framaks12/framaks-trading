import { prisma } from "./db";
import { sha256 } from "./crypto";
import { NotificationCategory, Prisma, Severity, UserRole, UserStatus } from "@prisma/client";
import { sendNotificationEmail } from "./mailer";

export const SESSION_COOKIE_NAME = "framaks_session";

export interface AuthenticatedUser {
  id: string;
  email: string;
  role: UserRole;
  status: UserStatus;
  emailVerifiedAt: Date | null;
  lastLoginAt: Date | null;
  createdAt: Date;
  profile: {
    fullName: string;
    phone: string | null;
    country: string | null;
    timezone: string;
    bio: string | null;
  } | null;
  preferences: {
    theme: "DARK" | "LIGHT";
    defaultSymbol: string;
    defaultTimeframe: number;
    defaultStake: number;
    confirmRealTrades: boolean;
    confirmDemoTrades: boolean;
    emailNotifications: boolean;
    soundAlerts: boolean;
  } | null;
  sessionId: string;
}

export async function resolveUserByRawSessionToken(
  rawToken: string | undefined
): Promise<AuthenticatedUser | null> {
  if (!rawToken || rawToken.length < 32) return null;
  const tokenHash = sha256(rawToken);

  const session = await prisma.session.findUnique({
    where: { tokenHash },
    include: {
      user: {
        include: {
          profile: true,
          preferences: true,
        },
      },
    },
  });

  if (!session || session.revokedAt || session.expiresAt < new Date()) {
    return null;
  }

  if (session.user.status === UserStatus.SUSPENDED) {
    return null;
  }

  return {
    id: session.user.id,
    email: session.user.email,
    role: session.user.role,
    status: session.user.status,
    emailVerifiedAt: session.user.emailVerifiedAt,
    lastLoginAt: session.user.lastLoginAt,
    createdAt: session.user.createdAt,
    profile: session.user.profile
      ? {
          fullName: session.user.profile.fullName,
          phone: session.user.profile.phone,
          country: session.user.profile.country,
          timezone: session.user.profile.timezone,
          bio: session.user.profile.bio,
        }
      : null,
    preferences: session.user.preferences
      ? {
          theme: session.user.preferences.theme,
          defaultSymbol: session.user.preferences.defaultSymbol,
          defaultTimeframe: session.user.preferences.defaultTimeframe,
          defaultStake: Number(session.user.preferences.defaultStake),
          confirmRealTrades: session.user.preferences.confirmRealTrades,
          confirmDemoTrades: session.user.preferences.confirmDemoTrades,
          emailNotifications: session.user.preferences.emailNotifications,
          soundAlerts: session.user.preferences.soundAlerts,
        }
      : null,
    sessionId: session.id,
  };
}

export async function logAudit(params: {
  userId?: string | null;
  actorRole?: string | null;
  action: string;
  resource: string;
  resourceId?: string | null;
  ipAddress?: string | null;
  details?: Record<string, unknown>;
}) {
  try {
    await prisma.auditLog.create({
      data: {
        userId: params.userId ?? null,
        actorRole: params.actorRole ?? null,
        action: params.action,
        resource: params.resource,
        resourceId: params.resourceId ?? null,
        ipAddress: params.ipAddress ?? null,
        detailsJson: params.details
          ? (params.details as Prisma.InputJsonValue)
          : undefined,
      },
    });
  } catch (err) {
    console.error("[AuditLog] write error:", err);
  }
}

export async function createNotification(params: {
  userId: string;
  category: NotificationCategory;
  severity?: Severity;
  title: string;
  message: string;
  metadata?: Record<string, unknown>;
  sendEmail?: boolean;
}) {
  try {
    const notification = await prisma.notification.create({
      data: {
        userId: params.userId,
        category: params.category,
        severity: params.severity ?? Severity.INFO,
        title: params.title,
        message: params.message,
        metadataJson: params.metadata
          ? (params.metadata as Prisma.InputJsonValue)
          : undefined,
      },
    });

    if (params.sendEmail) {
      const user = await prisma.user.findUnique({
        where: { id: params.userId },
        include: { preferences: true },
      });
      if (user?.preferences?.emailNotifications) {
        sendNotificationEmail(user.email, params.title, params.message).catch(
          () => {}
        );
      }
    }

    return notification;
  } catch (err) {
    console.error("[Notification] write error:", err);
    return null;
  }
}
