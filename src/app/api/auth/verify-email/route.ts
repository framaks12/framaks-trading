import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { jsonError } from "@/lib/security";
import { logAudit } from "@/lib/auth";

const schema = z.object({ token: z.string().min(16).max(200) });

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      return jsonError("Invalid verification token", 400);
    }
    const user = await prisma.user.findUnique({
      where: { verificationToken: parsed.data.token },
    });
    if (!user) {
      return jsonError("Verification token is invalid or already used", 400);
    }

    await prisma.user.update({
      where: { id: user.id },
      data: { emailVerifiedAt: new Date(), verificationToken: null },
    });

    await logAudit({
      userId: user.id,
      actorRole: user.role,
      action: "EMAIL_VERIFIED",
      resource: "User",
      resourceId: user.id,
    });

    return NextResponse.json({ ok: true, message: "Email address verified successfully." });
  } catch {
    return jsonError("Verification failed", 500);
  }
}
