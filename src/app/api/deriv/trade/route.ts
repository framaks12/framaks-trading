import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { AuthError, logAudit, requireUser } from "@/lib/auth";
import { derivManager } from "@/lib/deriv/manager";
import {
  acquireTradeIdempotencyLock,
  checkRateLimit,
  getClientIp,
  jsonError,
  releaseTradeIdempotencyLock,
  verifyCsrfOrigin,
} from "@/lib/security";
import { AccountType } from "@prisma/client";

const tradeSchema = z.object({
  derivAccountId: z.string().min(2).max(64),
  accountType: z.enum(["DEMO", "REAL"]),
  proposalId: z.string().min(4).max(200),
  maxPrice: z.number().positive().max(100000),
  symbol: z.string().min(2).max(30),
  symbolName: z.string().max(120).optional(),
  contractType: z.string().min(2).max(30),
  duration: z.number().int().positive().optional(),
  durationUnit: z.string().max(5).optional(),
  basis: z.enum(["stake", "payout"]).default("stake"),
  stake: z.number().positive().max(100000),
  confirmed: z.boolean(),
  realMoneyAcknowledged: z.boolean().optional(),
});

export async function POST(req: NextRequest) {
  if (!verifyCsrfOrigin(req)) return jsonError("Invalid origin", 403);
  let lockKey = "";

  try {
    const user = await requireUser(req);
    const ip = getClientIp(req);
    const rl = checkRateLimit(`deriv:trade:${user.id}`, 30, 60 * 1000);
    if (!rl.allowed) {
      return jsonError(`Trade rate limit reached. Retry in ${rl.retryAfterSec}s.`, 429);
    }

    const body = await req.json();
    const parsed = tradeSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError(parsed.error.issues[0]?.message || "Invalid trade parameters", 400);
    }

    const d = parsed.data;

    if (!d.confirmed) {
      return jsonError(
        "Explicit user confirmation is required before submitting a trade.",
        400,
        "CONFIRMATION_REQUIRED"
      );
    }

    // Platform safety settings check
    const settings = await prisma.platformSetting.findMany({
      where: { key: { in: ["maintenance_mode", "real_trading_enabled"] } },
    });
    const map = new Map(settings.map((s) => [s.key, s.valueJson as { enabled?: boolean }]));
    if (map.get("maintenance_mode")?.enabled === true) {
      return jsonError("Platform is in maintenance mode. Trading is temporarily paused.", 503);
    }
    if (d.accountType === "REAL" && map.get("real_trading_enabled")?.enabled === false) {
      return jsonError("Real-money trading is currently disabled by platform administration.", 403);
    }

    // Verify account ownership and strict Demo/Real isolation
    const account = await prisma.derivAccount.findUnique({
      where: {
        userId_derivAccountId: {
          userId: user.id,
          derivAccountId: d.derivAccountId,
        },
      },
      include: { connection: true },
    });

    if (!account || account.connection.status !== "CONNECTED") {
      return jsonError("Connected Deriv account not found or authorization inactive", 400);
    }

    if (account.accountType !== d.accountType) {
      return jsonError(
        "Account mode mismatch (Demo vs Real). Refresh and confirm your selected account.",
        409,
        "ACCOUNT_MODE_MISMATCH"
      );
    }

    if (account.accountType === AccountType.REAL && !d.realMoneyAcknowledged) {
      return jsonError(
        "Explicit real-money risk acknowledgment is required to trade on a Real account.",
        400,
        "REAL_MONEY_ACK_REQUIRED"
      );
    }

    // Duplicate trade submission prevention
    lockKey = `buy:${user.id}:${d.derivAccountId}:${d.proposalId}`;
    if (!acquireTradeIdempotencyLock(lockKey, 10000)) {
      return jsonError(
        "Duplicate trade submission detected for this proposal.",
        409,
        "DUPLICATE_SUBMISSION"
      );
    }

    const { buy, recordId } = await derivManager.buyContract({
      userId: user.id,
      derivAccountId: account.derivAccountId,
      proposalId: d.proposalId,
      maxPrice: d.maxPrice,
      symbol: d.symbol,
      symbolName: d.symbolName,
      contractType: d.contractType,
      duration: d.duration,
      durationUnit: d.durationUnit,
      basis: d.basis,
      currency: account.currency,
      stake: d.stake,
      isAutomated: false,
    });

    await logAudit({
      userId: user.id,
      actorRole: user.role,
      action: "TRADE_EXECUTED",
      resource: "ContractRecord",
      resourceId: String(buy.contract_id),
      ipAddress: ip,
      details: {
        derivAccountId: account.derivAccountId,
        accountType: account.accountType,
        symbol: d.symbol,
        contractType: d.contractType,
        buyPrice: buy.buy_price,
        payout: buy.payout,
      },
    });

    return NextResponse.json({
      ok: true,
      recordId,
      contract: buy,
      accountType: account.accountType,
      currency: account.currency,
    });
  } catch (err) {
    if (lockKey) releaseTradeIdempotencyLock(lockKey);
    if (err instanceof AuthError) return jsonError(err.message, err.status);
    return jsonError(
      (err as Error).message || "Deriv trade execution failed",
      400,
      "TRADE_EXECUTION_ERROR"
    );
  }
}
