import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { generateSecureToken, hashPassword } from "@/lib/crypto";
import {
  buildSessionCookieOptions,
  createNotification,
  createUserSession,
  logAudit,
} from "@/lib/auth";
import { checkRateLimit, getClientIp, jsonError, verifyCsrfOrigin } from "@/lib/security";
import { sendVerificationEmail } from "@/lib/mailer";
import { NotificationCategory, Severity } from "@prisma/client";

const registerSchema = z.object({
  email: z.string().email().max(160),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(128)
    .regex(/[A-Z]/, "Password must include at least one uppercase letter")
    .regex(/[0-9]/, "Password must include at least one number"),
  fullName: z.string().min(2).max(100),
  country: z.string().max(80).optional(),
  timezone: z.string().max(64).optional(),
});

export async function POST(req: NextRequest) {
  if (!verifyCsrfOrigin(req)) {
    return jsonError("Invalid request origin", 403, "CSRF_FAILED");
  }

  const ip = getClientIp(req);
  const rl = checkRateLimit(`auth:register:${ip}`, 10, 15 * 60 * 1000);
  if (!rl.allowed) {
    return jsonError(
      `Too many registration attempts. Retry in ${rl.retryAfterSec}s.`,
      429,
      "RATE_LIMITED"
    );
  }

  try {
    const body = await req.json();
    const parsed = registerSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError(
        parsed.error.issues[0]?.message || "Invalid registration fields",
        400,
        "VALIDATION_ERROR"
      );
    }

    const email = parsed.data.email.trim().toLowerCase();
    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) {
      return jsonError(
        "An account with this email address already exists",
        409,
        "EMAIL_EXISTS"
      );
    }

    const verificationToken = generateSecureToken(24);
    const user = await prisma.user.create({
      data: {
        email,
        passwordHash: hashPassword(parsed.data.password),
        verificationToken,
        lastLoginAt: new Date(),
        profile: {
          create: {
            fullName: parsed.data.fullName.trim(),
            country: parsed.data.country?.trim() || null,
            timezone: parsed.data.timezone || "UTC",
          },
        },
        preferences: {
          create: {
            theme: "DARK",
            defaultSymbol: "1HZ100V",
            defaultTimeframe: 60,
            defaultStake: 1.0,
          },
        },
      },
      include: { profile: true, preferences: true },
    });

    const appUrl =
      process.env.APP_URL ||
      process.env.NEXT_PUBLIC_APP_URL ||
      "http://localhost:3000";
    const verifyUrl = `${appUrl}/verify-email?token=${verificationToken}`;
    const mailResult = await sendVerificationEmail(email, verifyUrl).catch(
      () => ({ delivered: false, mode: "log" as const })
    );

    const { rawToken, expiresAt } = await createUserSession(
      user.id,
      ip,
      req.headers.get("user-agent") || undefined
    );

    await prisma.loginActivity.create({
      data: {
        userId: user.id,
        email,
        ipAddress: ip,
        userAgent: req.headers.get("user-agent")?.slice(0, 300),
        success: true,
        reason: "registration",
      },
    });

    await logAudit({
      userId: user.id,
      actorRole: user.role,
      action: "USER_REGISTERED",
      resource: "User",
      resourceId: user.id,
      ipAddress: ip,
    });

    await createNotification({
      userId: user.id,
      category: NotificationCategory.SECURITY,
      severity: Severity.INFO,
      title: "Welcome to Framaks Trading",
      message:
        "Your account has been created. Connect your Deriv Demo or Real account to begin trading with live official Deriv feeds.",
    });

    const res = NextResponse.json(
      {
        user: {
          id: user.id,
          email: user.email,
          role: user.role,
          emailVerifiedAt: user.emailVerifiedAt,
          profile: user.profile,
        },
        emailVerification: {
          sent: mailResult.delivered,
          ...(mailResult.mode === "log" ? { verifyUrl } : {}),
        },
      },
      { status: 201 }
    );
    res.cookies.set({
      ...buildSessionCookieOptions(expiresAt),
      value: rawToken,
    });
    return res;
  } catch (err) {
    console.error("[register] error:", err);
    return jsonError("Registration failed", 500, "INTERNAL_ERROR");
  }
}
