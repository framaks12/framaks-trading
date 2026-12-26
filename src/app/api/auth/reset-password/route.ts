import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { hashPassword } from "@/lib/crypto";
import { jsonError } from "@/lib/security";
import { logAudit } from "@/lib/auth";

const schema = z.object({
  token: z.string().min(16).max(200),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(128)
    .regex(/[A-Z]/, "Password must include an uppercase letter")
    .regex(/[0-9]/, "Password must include a number"),
});

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      return jsonError(parsed.error.issues[0]?.message || "Invalid input", 400);
    }

    const user = await prisma.user.findUnique({
      where: { resetToken: parsed.data.token },
    });
    if (
      !user ||
      !user.resetTokenExpiresAt ||
      user.resetTokenExpiresAt < new Date()
    ) {
      return jsonError("Reset token is invalid or has expired", 400);
    }

    await prisma.$transaction([
      prisma.user.update({
        where: { id: user.id },
        data: {
          passwordHash: hashPassword(parsed.data.password),
          resetToken: null,
          resetTokenExpiresAt: null,
        },
      }),
      prisma.session.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    ]);

    await logAudit({
      userId: user.id,
      actorRole: user.role,
      action: "PASSWORD_RESET_COMPLETED",
      resource: "User",
      resourceId: user.id,
    });

    return NextResponse.json({
      ok: true,
      message: "Password updated. All existing sessions have been signed out.",
    });
  } catch {
    return jsonError("Password reset failed", 500);
  }
}
