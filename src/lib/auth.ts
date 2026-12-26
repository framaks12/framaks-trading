import { cookies } from "next/headers";
import { NextRequest } from "next/server";
import { prisma } from "./db";
import { generateSecureToken, sha256 } from "./crypto";
import { UserRole } from "@prisma/client";
import {
  AuthenticatedUser,
  SESSION_COOKIE_NAME,
  resolveUserByRawSessionToken,
  logAudit,
  createNotification,
} from "./session-core";

export {
  SESSION_COOKIE_NAME,
  resolveUserByRawSessionToken,
  logAudit,
  createNotification,
};
export type { AuthenticatedUser };

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export async function createUserSession(
  userId: string,
  ipAddress?: string,
  userAgent?: string
): Promise<{ rawToken: string; expiresAt: Date; sessionId: string }> {
  const rawToken = generateSecureToken(32);
  const tokenHash = sha256(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  const session = await prisma.session.create({
    data: {
      userId,
      tokenHash,
      ipAddress: ipAddress || null,
      userAgent: userAgent ? userAgent.slice(0, 300) : null,
      expiresAt,
    },
  });

  return { rawToken, expiresAt, sessionId: session.id };
}

export function buildSessionCookieOptions(expiresAt: Date) {
  return {
    name: SESSION_COOKIE_NAME,
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires: expiresAt,
  };
}

export async function getCurrentUser(
  req?: NextRequest
): Promise<AuthenticatedUser | null> {
  if (req) {
    const token = req.cookies.get(SESSION_COOKIE_NAME)?.value;
    return resolveUserByRawSessionToken(token);
  }
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  return resolveUserByRawSessionToken(token);
}

export async function requireUser(
  req?: NextRequest
): Promise<AuthenticatedUser> {
  const user = await getCurrentUser(req);
  if (!user) {
    throw new AuthError("Authentication required", 401);
  }
  return user;
}

export async function requireAdmin(
  req?: NextRequest
): Promise<AuthenticatedUser> {
  const user = await requireUser(req);
  if (user.role !== UserRole.ADMIN && user.role !== UserRole.SUPER_ADMIN) {
    throw new AuthError("Administrator privileges required", 403);
  }
  return user;
}

export class AuthError extends Error {
  status: number;
  constructor(message: string, status = 401) {
    super(message);
    this.status = status;
  }
}
