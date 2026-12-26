import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { derivManager } from "@/lib/deriv/manager";
import { checkRateLimit, getClientIp, jsonError, verifyCsrfOrigin } from "@/lib/security";

const proposalSchema = z.object({
  symbol: z.string().min(2).max(30),
  contractType: z.string().min(2).max(30),
  amount: z.number().positive().max(100000),
  basis: z.enum(["stake", "payout"]).default("stake"),
  currency: z.string().min(3).max(8).default("USD"),
  duration: z.number().int().positive().optional(),
  durationUnit: z.enum(["t", "s", "m", "h", "d"]).optional(),
  barrier: z.string().max(40).optional(),
  barrier2: z.string().max(40).optional(),
  multiplier: z.number().int().positive().optional(),
  growthRate: z.number().positive().max(0.05).optional(),
  stopLoss: z.number().positive().optional(),
  takeProfit: z.number().positive().optional(),
  derivAccountId: z.string().optional(),
});

export async function POST(req: NextRequest) {
  if (!verifyCsrfOrigin(req)) return jsonError("Invalid origin", 403);
  const ip = getClientIp(req);
  const rl = checkRateLimit(`deriv:proposal:${ip}`, 120, 60 * 1000);
  if (!rl.allowed) return jsonError("Too many proposal requests", 429);

  try {
    const body = await req.json();
    const parsed = proposalSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError(parsed.error.issues[0]?.message || "Invalid proposal parameters", 400);
    }

    const d = parsed.data;
    const user = await getCurrentUser(req);
    let targetAccountId: string | null = null;
    let currency = d.currency;

    if (user) {
      const account = d.derivAccountId
        ? await prisma.derivAccount.findUnique({
            where: {
              userId_derivAccountId: {
                userId: user.id,
                derivAccountId: d.derivAccountId,
              },
            },
          })
        : await prisma.derivAccount.findFirst({
            where: { userId: user.id, isActive: true },
          });
      if (account) {
        targetAccountId = account.derivAccountId;
        currency = account.currency;
      }
    }

    const isMultiplier = d.contractType === "MULTUP" || d.contractType === "MULTDOWN";
    const isAccumulator = d.contractType === "ACCU";

    const proposal = await derivManager.getProposal(
      user?.id || null,
      targetAccountId,
      {
        amount: d.amount,
        basis: d.basis,
        contract_type: d.contractType,
        currency,
        underlying_symbol: d.symbol,
        ...(isMultiplier || isAccumulator
          ? {}
          : {
              duration: d.duration ?? 5,
              duration_unit: d.durationUnit ?? "t",
            }),
        ...(d.barrier ? { barrier: d.barrier } : {}),
        ...(d.barrier2 ? { barrier2: d.barrier2 } : {}),
        ...(isMultiplier ? { multiplier: d.multiplier || 10 } : {}),
        ...(isAccumulator ? { growth_rate: d.growthRate || 0.01 } : {}),
        ...((isMultiplier || isAccumulator) && (d.stopLoss || d.takeProfit)
          ? {
              limit_order: {
                ...(d.stopLoss ? { stop_loss: d.stopLoss } : {}),
                ...(d.takeProfit ? { take_profit: d.takeProfit } : {}),
              },
            }
          : {}),
      }
    );

    const askPrice = Number(proposal.ask_price);
    const payout = Number(proposal.payout || 0);
    const potentialProfit = payout > 0 ? Number((payout - askPrice).toFixed(4)) : null;
    const returnPct =
      potentialProfit !== null && askPrice > 0
        ? Number(((potentialProfit / askPrice) * 100).toFixed(2))
        : null;

    return NextResponse.json({
      proposal: {
        ...proposal,
        currency,
        potentialProfit,
        returnPct,
      },
    });
  } catch (err) {
    return jsonError(
      (err as Error).message || "Unable to fetch price proposal from Deriv",
      400,
      "PROPOSAL_ERROR"
    );
  }
}
