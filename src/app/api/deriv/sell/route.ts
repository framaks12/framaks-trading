import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { AuthError, logAudit, requireUser } from "@/lib/auth";
import { derivManager } from "@/lib/deriv/manager";
import { getClientIp, jsonError, verifyCsrfOrigin } from "@/lib/security";

const sellSchema = z.object({
  derivAccountId: z.string().min(2).max(64),
  contractId: z.number().int().positive(),
  price: z.number().min(0).default(0),
});

export async function POST(req: NextRequest) {
  if (!verifyCsrfOrigin(req)) return jsonError("Invalid origin", 403);
  try {
    const user = await requireUser(req);
    const body = await req.json();
    const parsed = sellSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError("Valid derivAccountId and contractId are required", 400);
    }

    const result = await derivManager.sellContract(
      user.id,
      parsed.data.derivAccountId,
      parsed.data.contractId,
      parsed.data.price
    );

    await logAudit({
      userId: user.id,
      actorRole: user.role,
      action: "CONTRACT_SOLD_EARLY",
      resource: "ContractRecord",
      resourceId: String(parsed.data.contractId),
      ipAddress: getClientIp(req),
      details: {
        derivAccountId: parsed.data.derivAccountId,
        soldFor: result.sold_for,
        balanceAfter: result.balance_after,
      },
    });

    return NextResponse.json({ ok: true, sell: result });
  } catch (err) {
    if (err instanceof AuthError) return jsonError(err.message, err.status);
    return jsonError((err as Error).message || "Failed to sell contract", 400);
  }
}
