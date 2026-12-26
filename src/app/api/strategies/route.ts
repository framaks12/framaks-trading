import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { AuthError, createNotification, logAudit, requireUser } from "@/lib/auth";
import { getClientIp, jsonError, verifyCsrfOrigin } from "@/lib/security";
import { NotificationCategory, Prisma, Severity, StrategyLogLevel } from "@prisma/client";

const entryRuleSchema = z.object({
  type: z.enum(["EMA_CROSS", "RSI_THRESHOLD", "BOLLINGER_BREAKOUT", "MACD_CROSS"]),
  direction: z.enum(["CALL", "PUT", "MULTUP", "MULTDOWN"]),
  fastPeriod: z.number().int().min(2).max(100).optional(),
  slowPeriod: z.number().int().min(5).max(200).optional(),
  rsiPeriod: z.number().int().min(2).max(50).optional(),
  rsiOverbought: z.number().min(50).max(95).optional(),
  rsiOversold: z.number().min(5).max(50).optional(),
  bbPeriod: z.number().int().min(5).max(100).optional(),
  bbStdDev: z.number().min(1).max(4).optional(),
  cooldownSec: z.number().int().min(30).max(3600).default(60),
});

const createStrategySchema = z.object({
  name: z.string().min(2).max(100),
  description: z.string().max(400).optional(),
  derivAccountId: z.string().min(2).max(64),
  symbol: z.string().min(2).max(30),
  contractType: z.enum(["CALL", "PUT", "MULTUP", "MULTDOWN"]),
  timeframe: z.number().int().min(60).max(86400).default(60),
  stake: z.number().positive().max(10000),
  duration: z.number().int().min(1).max(1000).default(5),
  durationUnit: z.enum(["t", "s", "m", "h", "d"]).default("t"),
  multiplier: z.number().int().min(10).max(1000).optional().nullable(),
  entryRule: entryRuleSchema,
  stopLoss: z.number().positive().optional().nullable(),
  takeProfit: z.number().positive().optional().nullable(),
  maxDailyLoss: z.number().positive().max(100000),
  maxDailyTrades: z.number().int().min(1).max(500).default(10),
  scheduleStartHour: z.number().int().min(0).max(23).default(0),
  scheduleEndHour: z.number().int().min(0).max(23).default(23),
  explicitUserAuthorization: z.boolean().default(false),
});

export async function GET(req: NextRequest) {
  try {
    const user = await requireUser(req);
    const [strategies, logs] = await Promise.all([
      prisma.automatedStrategy.findMany({
        where: { userId: user.id },
        include: {
          contracts: {
            select: { status: true, profit: true },
          },
        },
        orderBy: { createdAt: "desc" },
      }),
      prisma.strategyExecutionLog.findMany({
        where: { userId: user.id },
        orderBy: { createdAt: "desc" },
        take: 60,
        include: { strategy: { select: { name: true, symbol: true, accountType: true } } },
      }),
    ]);

    return NextResponse.json({
      strategies: strategies.map((s) => {
        const totalTrades = s.contracts.length;
        const won = s.contracts.filter((c) => c.status === "WON").length;
        const netPnl = s.contracts.reduce((acc, c) => acc + Number(c.profit || 0), 0);
        return {
          id: s.id,
          name: s.name,
          description: s.description,
          derivAccountId: s.derivAccountId,
          accountType: s.accountType,
          symbol: s.symbol,
          contractType: s.contractType,
          timeframe: s.timeframe,
          stake: Number(s.stake),
          duration: s.duration,
          durationUnit: s.durationUnit,
          multiplier: s.multiplier,
          entryRule: s.entryRuleJson,
          stopLoss: s.stopLoss ? Number(s.stopLoss) : null,
          takeProfit: s.takeProfit ? Number(s.takeProfit) : null,
          maxDailyLoss: Number(s.maxDailyLoss),
          maxDailyTrades: s.maxDailyTrades,
          dailyTradesCount: s.dailyTradesCount,
          dailyLossAmount: Number(s.dailyLossAmount),
          scheduleStartHour: s.scheduleStartHour,
          scheduleEndHour: s.scheduleEndHour,
          isAuthorized: s.isAuthorized,
          authorizedAt: s.authorizedAt,
          isActive: s.isActive,
          lastEvaluatedAt: s.lastEvaluatedAt,
          lastExecutedAt: s.lastExecutedAt,
          createdAt: s.createdAt,
          stats: {
            totalTrades,
            won,
            winRate: totalTrades > 0 ? Number(((won / totalTrades) * 100).toFixed(1)) : 0,
            netPnl: Number(netPnl.toFixed(2)),
          },
        };
      }),
      logs: logs.map((l) => ({
        id: l.id,
        strategyId: l.strategyId,
        strategyName: l.strategy.name,
        symbol: l.strategy.symbol,
        accountType: l.strategy.accountType,
        level: l.level,
        message: l.message,
        contractId: l.contractId,
        profit: l.profit ? Number(l.profit) : null,
        signalData: l.signalDataJson,
        createdAt: l.createdAt,
      })),
    });
  } catch (err) {
    if (err instanceof AuthError) return jsonError(err.message, err.status);
    return jsonError("Failed to fetch strategies", 500);
  }
}

export async function POST(req: NextRequest) {
  if (!verifyCsrfOrigin(req)) return jsonError("Invalid origin", 403);
  try {
    const user = await requireUser(req);
    const body = await req.json();
    const parsed = createStrategySchema.safeParse(body);
    if (!parsed.success) {
      return jsonError(parsed.error.issues[0]?.message || "Invalid strategy config", 400);
    }

    const d = parsed.data;
    const account = await prisma.derivAccount.findUnique({
      where: {
        userId_derivAccountId: {
          userId: user.id,
          derivAccountId: d.derivAccountId,
        },
      },
    });
    if (!account) {
      return jsonError("Selected Deriv account not found", 404);
    }

    const strategy = await prisma.automatedStrategy.create({
      data: {
        userId: user.id,
        derivAccountId: account.derivAccountId,
        accountType: account.accountType,
        name: d.name.trim(),
        description: d.description?.trim() || null,
        symbol: d.symbol,
        contractType: d.contractType,
        timeframe: d.timeframe,
        stake: d.stake,
        duration: d.duration,
        durationUnit: d.durationUnit,
        multiplier: d.multiplier ?? null,
        entryRuleJson: d.entryRule as unknown as Prisma.InputJsonValue,
        stopLoss: d.stopLoss ?? null,
        takeProfit: d.takeProfit ?? null,
        maxDailyLoss: d.maxDailyLoss,
        maxDailyTrades: d.maxDailyTrades,
        scheduleStartHour: d.scheduleStartHour,
        scheduleEndHour: d.scheduleEndHour,
        isAuthorized: d.explicitUserAuthorization,
        authorizedAt: d.explicitUserAuthorization ? new Date() : null,
        isActive: false, // Always created paused until user explicitly activates
      },
    });

    await prisma.strategyExecutionLog.create({
      data: {
        strategyId: strategy.id,
        userId: user.id,
        level: StrategyLogLevel.INFO,
        message: `Strategy "${strategy.name}" created for ${strategy.symbol} (${strategy.accountType} ${strategy.derivAccountId}).`,
      },
    });

    await logAudit({
      userId: user.id,
      actorRole: user.role,
      action: "STRATEGY_CREATED",
      resource: "AutomatedStrategy",
      resourceId: strategy.id,
      ipAddress: getClientIp(req),
      details: { symbol: strategy.symbol, accountType: strategy.accountType },
    });

    return NextResponse.json({ ok: true, id: strategy.id }, { status: 201 });
  } catch (err) {
    if (err instanceof AuthError) return jsonError(err.message, err.status);
    return jsonError("Failed to create strategy", 500);
  }
}

const patchSchema = z.object({
  id: z.string().min(4),
  isActive: z.boolean().optional(),
  isAuthorized: z.boolean().optional(),
  stake: z.number().positive().max(10000).optional(),
  maxDailyLoss: z.number().positive().max(100000).optional(),
  maxDailyTrades: z.number().int().min(1).max(500).optional(),
});

export async function PATCH(req: NextRequest) {
  if (!verifyCsrfOrigin(req)) return jsonError("Invalid origin", 403);
  try {
    const user = await requireUser(req);
    const body = await req.json();
    const parsed = patchSchema.safeParse(body);
    if (!parsed.success) return jsonError("Invalid update payload", 400);

    const existing = await prisma.automatedStrategy.findFirst({
      where: { id: parsed.data.id, userId: user.id },
    });
    if (!existing) return jsonError("Strategy not found", 404);

    const nextAuthorized =
      parsed.data.isAuthorized !== undefined
        ? parsed.data.isAuthorized
        : existing.isAuthorized;
    const nextActive =
      parsed.data.isActive !== undefined ? parsed.data.isActive : existing.isActive;

    if (nextActive && !nextAuthorized) {
      return jsonError(
        "Explicit user authorization is required before activating automated trading.",
        400,
        "AUTHORIZATION_REQUIRED"
      );
    }

    const updated = await prisma.automatedStrategy.update({
      where: { id: existing.id },
      data: {
        isAuthorized: nextAuthorized,
        ...(parsed.data.isAuthorized ? { authorizedAt: new Date() } : {}),
        isActive: nextActive,
        ...(parsed.data.stake !== undefined ? { stake: parsed.data.stake } : {}),
        ...(parsed.data.maxDailyLoss !== undefined
          ? { maxDailyLoss: parsed.data.maxDailyLoss }
          : {}),
        ...(parsed.data.maxDailyTrades !== undefined
          ? { maxDailyTrades: parsed.data.maxDailyTrades }
          : {}),
      },
    });

    if (parsed.data.isActive !== undefined && parsed.data.isActive !== existing.isActive) {
      await prisma.strategyExecutionLog.create({
        data: {
          strategyId: updated.id,
          userId: user.id,
          level: StrategyLogLevel.INFO,
          message: updated.isActive
            ? `Strategy activated by user (${updated.accountType}).`
            : "Strategy paused by user.",
        },
      });
      await createNotification({
        userId: user.id,
        category: NotificationCategory.STRATEGY,
        severity: updated.isActive ? Severity.INFO : Severity.WARNING,
        title: updated.isActive ? "Strategy Activated" : "Strategy Paused",
        message: `"${updated.name}" (${updated.symbol} / ${updated.accountType}) is now ${updated.isActive ? "ACTIVE" : "PAUSED"}.`,
      });
    }

    return NextResponse.json({ ok: true, isActive: updated.isActive, isAuthorized: updated.isAuthorized });
  } catch (err) {
    if (err instanceof AuthError) return jsonError(err.message, err.status);
    return jsonError("Failed to update strategy", 500);
  }
}

export async function DELETE(req: NextRequest) {
  if (!verifyCsrfOrigin(req)) return jsonError("Invalid origin", 403);
  try {
    const user = await requireUser(req);
    const id = req.nextUrl.searchParams.get("id");
    if (!id) return jsonError("Strategy id is required", 400);

    await prisma.automatedStrategy.deleteMany({
      where: { id, userId: user.id },
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof AuthError) return jsonError(err.message, err.status);
    return jsonError("Failed to delete strategy", 500);
  }
}
