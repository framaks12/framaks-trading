import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { verifyPassword } from "@/lib/crypto";
import {
  buildSessionCookieOptions,
  createUserSession,
  logAudit,
} from "@/lib/auth";
import { checkRateLimit, getClientIp, jsonError, verifyCsrfOrigin } from "@/lib/security";
import { UserStatus } from "@prisma/client";

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export async function POST(req: NextRequest) {
  if (!verifyCsrfOrigin(req)) {
    return jsonError("Invalid request origin", 403, "CSRF_FAILED");
  }

  const ip = getClientIp(req);
  const rl = checkRateLimit(`auth:login:${ip}`, 20, 15 * 60 * 1000);
  if (!rl.allowed) {
    return jsonError(
      `Too many login attempts. Retry in ${rl.retryAfterSec}s.`,
      429,
      "RATE_LIMITED"
    );
  }

  try {
    const body = await req.json();
    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError("Valid email and password are required", 400, "VALIDATION_ERROR");
    }

    const email = parsed.data.email.trim().toLowerCase();
    const ua = req.headers.get("user-agent")?.slice(0, 300) || undefined;
    const user = await prisma.user.findUnique({
      where: { email },
      include: { profile: true },
    });

    if (!user || !verifyPassword(parsed.data.password, user.passwordHash)) {
      await prisma.loginActivity.create({
        data: {
          userId: user?.id ?? null,
          email,
          ipAddress: ip,
          userAgent: ua,
          success: false,
          reason: "invalid_credentials",
        },
      });
      return jsonError("Invalid email or password", 401, "INVALID_CREDENTIALS");
    }

    if (user.status === UserStatus.SUSPENDED) {
      await prisma.loginActivity.create({
        data: {
          userId: user.id,
          email,
          ipAddress: ip,
          userAgent: ua,
          success: false,
          reason: "account_suspended",
        },
      });
      return jsonError(
        "Your account has been suspended. Contact support for assistance.",
        403,
        "ACCOUNT_SUSPENDED"
      );
    }

    const { rawToken, expiresAt } = await createUserSession(user.id, ip, ua);
    await prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });

    await prisma.loginActivity.create({
      data: {
        userId: user.id,
        email,
        ipAddress: ip,
        userAgent: ua,
        success: true,
        reason: "password_login",
      },
    });

    await logAudit({
      userId: user.id,
      actorRole: user.role,
      action: "USER_LOGIN",
      resource: "Session",
      ipAddress: ip,
    });

    const res = NextResponse.json({
      user: {
        id: user.id,
        email: user.email,
        role: user.role,
        emailVerifiedAt: user.emailVerifiedAt,
        profile: user.profile,
      },
    });
    res.cookies.set({
      ...buildSessionCookieOptions(expiresAt),
      value: rawToken,
    });
    return res;
  } catch (err) {
    console.error("[login] error:", err);
    return jsonError("Login failed", 500, "INTERNAL_ERROR");
  }
}
