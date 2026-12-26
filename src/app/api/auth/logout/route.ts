import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getCurrentUser, logAudit, SESSION_COOKIE_NAME } from "@/lib/auth";
import { getClientIp, verifyCsrfOrigin, jsonError } from "@/lib/security";

export async function POST(req: NextRequest) {
  if (!verifyCsrfOrigin(req)) {
    return jsonError("Invalid request origin", 403, "CSRF_FAILED");
  }

  const user = await getCurrentUser(req);
  if (user) {
    await prisma.session
      .update({
        where: { id: user.sessionId },
        data: { revokedAt: new Date() },
      })
      .catch(() => {});

    await logAudit({
      userId: user.id,
      actorRole: user.role,
      action: "USER_LOGOUT",
      resource: "Session",
      resourceId: user.sessionId,
      ipAddress: getClientIp(req),
    });
  }

  const res = NextResponse.json({ ok: true });
  res.cookies.set({
    name: SESSION_COOKIE_NAME,
    value: "",
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
  return res;
}
