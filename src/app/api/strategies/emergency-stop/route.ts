import { NextRequest, NextResponse } from "next/server";
import { AuthError, requireUser } from "@/lib/auth";
import { automationEngine } from "@/lib/automation/engine";
import { jsonError, verifyCsrfOrigin } from "@/lib/security";

export async function POST(req: NextRequest) {
  if (!verifyCsrfOrigin(req)) return jsonError("Invalid origin", 403);
  try {
    const user = await requireUser(req);
    const body = await req.json().catch(() => ({}));
    const isAdminGlobal =
      body?.scope === "global" &&
      (user.role === "ADMIN" || user.role === "SUPER_ADMIN");

    const result = await automationEngine.emergencyStopAll(
      isAdminGlobal ? undefined : user.id,
      user.role
    );

    return NextResponse.json({
      ok: true,
      stoppedCount: result.stoppedCount,
      message:
        result.stoppedCount > 0
          ? `Emergency stop executed: ${result.stoppedCount} active strategy(ies) halted immediately.`
          : "No active strategies were running.",
    });
  } catch (err) {
    if (err instanceof AuthError) return jsonError(err.message, err.status);
    return jsonError("Emergency stop failed", 500);
  }
}
