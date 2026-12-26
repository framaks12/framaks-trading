import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { generateSecureToken } from "@/lib/crypto";
import { checkRateLimit, getClientIp, jsonError } from "@/lib/security";
import { sendPasswordResetEmail } from "@/lib/mailer";
import { logAudit } from "@/lib/auth";

const schema = z.object({ email: z.string().email() });

export async function POST(req: NextRequest) {
  const ip = getClientIp(req);
  const rl = checkRateLimit(`auth:forgot:${ip}`, 5, 15 * 60 * 1000);
  if (!rl.allowed) {
    return jsonError(`Too many requests. Retry in ${rl.retryAfterSec}s.`, 429);
  }

  try {
    const body = await req.json();
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      return jsonError("Valid email address is required", 400);
    }

    const email = parsed.data.email.trim().toLowerCase();
    const user = await prisma.user.findUnique({ where: { email } });
    if (user) {
      const resetToken = generateSecureToken(24);
      const resetTokenExpiresAt = new Date(Date.now() + 60 * 60 * 1000);
      await prisma.user.update({
        where: { id: user.id },
        data: { resetToken, resetTokenExpiresAt },
      });

      const appUrl =
        process.env.APP_URL ||
        process.env.NEXT_PUBLIC_APP_URL ||
        "http://localhost:3000";
      const resetUrl = `${appUrl}/reset-password?token=${resetToken}`;
      const mail = await sendPasswordResetEmail(email, resetUrl).catch(() => ({
        delivered: false,
        mode: "log" as const,
      }));

      await logAudit({
        userId: user.id,
        actorRole: user.role,
        action: "PASSWORD_RESET_REQUESTED",
        resource: "User",
        resourceId: user.id,
        ipAddress: ip,
      });

      return NextResponse.json({
        ok: true,
        message: "If an account exists for that email, a password reset link has been issued.",
        ...(mail.mode === "log" && process.env.NODE_ENV !== "production"
          ? { devResetUrl: resetUrl }
          : {}),
      });
    }

    return NextResponse.json({
      ok: true,
      message: "If an account exists for that email, a password reset link has been issued.",
    });
  } catch {
    return jsonError("Failed to process password reset request", 500);
  }
}
