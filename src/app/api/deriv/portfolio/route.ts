import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { AuthError, requireUser } from "@/lib/auth";
import { derivManager } from "@/lib/deriv/manager";
import { jsonError } from "@/lib/security";

export async function GET(req: NextRequest) {
  try {
    const user = await requireUser(req);
    const requestedAccountId = req.nextUrl.searchParams.get("derivAccountId")?.trim();
    const limit = Math.min(100, Math.max(10, Number(req.nextUrl.searchParams.get("limit") || 50)));

    const account = requestedAccountId
      ? await prisma.derivAccount.findUnique({
          where: {
            userId_derivAccountId: {
              userId: user.id,
              derivAccountId: requestedAccountId,
            },
          },
        })
      : await prisma.derivAccount.findFirst({
          where: { userId: user.id, isActive: true },
        });

    if (!account) {
      return NextResponse.json({
        connected: false,
        account: null,
        openPositions: [],
        profitTable: [],
        statement: [],
        performance: {
          totalPnl: 0,
          dailyPnl: 0,
          weeklyPnl: 0,
          monthlyPnl: 0,
          winRate: 0,
          totalTrades: 0,
          wonTrades: 0,
          lostTrades: 0,
          equityCurve: [],
        },
        dbContracts: [],
      });
    }

    // Fetch live verified data from Deriv WS for THIS exact account (never mixing Demo and Real!)
    const [liveBalance, livePortfolio, liveProfitTable, liveStatement, dbContracts] =
      await Promise.all([
        derivManager.getBalance(user.id, account.derivAccountId).catch(() => ({
          balance: Number(account.balance),
          currency: account.currency,
          loginid: account.derivAccountId,
        })),
        derivManager.getPortfolio(user.id, account.derivAccountId).catch(() => ({
          contracts: [],
          detailed: [],
        })),
        derivManager.getProfitTable(user.id, account.derivAccountId, limit, 0).catch(() => ({
          count: 0,
          transactions: [],
        })),
        derivManager.getStatement(user.id, account.derivAccountId, limit, 0).catch(() => ({
          count: 0,
          transactions: [],
        })),
        prisma.contractRecord.findMany({
          where: {
            userId: user.id,
            derivAccountId: account.derivAccountId,
            accountType: account.accountType,
          },
          orderBy: { createdAt: "desc" },
          take: limit,
        }),
      ]);

    // Calculate verified Daily / Weekly / Monthly performance strictly from Deriv profit_table
    const nowSec = Math.floor(Date.now() / 1000);
    const dayAgo = nowSec - 86400;
    const weekAgo = nowSec - 7 * 86400;
    const monthAgo = nowSec - 30 * 86400;

    let totalPnl = 0;
    let dailyPnl = 0;
    let weeklyPnl = 0;
    let monthlyPnl = 0;
    let wonTrades = 0;
    let lostTrades = 0;

    const sortedTx = [...liveProfitTable.transactions].sort(
      (a, b) => (a.sell_time || a.purchase_time) - (b.sell_time || b.purchase_time)
    );

    let cumulative = 0;
    const equityCurve: { time: number; cumulativePnl: number; tradePnl: number }[] = [];

    for (const tx of sortedTx) {
      const pnl = Number((Number(tx.sell_price) - Number(tx.buy_price)).toFixed(4));
      const ts = tx.sell_time || tx.purchase_time;
      totalPnl += pnl;
      if (ts >= dayAgo) dailyPnl += pnl;
      if (ts >= weekAgo) weeklyPnl += pnl;
      if (ts >= monthAgo) monthlyPnl += pnl;
      if (pnl > 0) wonTrades += 1;
      else if (pnl < 0) lostTrades += 1;

      cumulative = Number((cumulative + pnl).toFixed(4));
      equityCurve.push({ time: ts, cumulativePnl: cumulative, tradePnl: pnl });
    }

    const totalTrades = sortedTx.length;
    const winRate =
      totalTrades > 0 ? Number(((wonTrades / totalTrades) * 100).toFixed(1)) : 0;

    // Annotate automated flag from DB records
    const automatedMap = new Map(
      dbContracts.map((c) => [c.contractId, { isAutomated: c.isAutomated, strategyId: c.strategyId }])
    );

    return NextResponse.json({
      connected: true,
      account: {
        id: account.id,
        derivAccountId: account.derivAccountId,
        accountType: account.accountType,
        currency: liveBalance.currency || account.currency,
        balance: Number(liveBalance.balance),
        status: account.status,
      },
      openPositions: livePortfolio.detailed.length > 0
        ? livePortfolio.detailed
        : livePortfolio.contracts,
      profitTable: liveProfitTable.transactions.map((tx) => ({
        ...tx,
        profit: Number((Number(tx.sell_price) - Number(tx.buy_price)).toFixed(4)),
        isAutomated: automatedMap.get(String(tx.contract_id))?.isAutomated || false,
      })),
      statement: liveStatement.transactions,
      performance: {
        totalPnl: Number(totalPnl.toFixed(2)),
        dailyPnl: Number(dailyPnl.toFixed(2)),
        weeklyPnl: Number(weeklyPnl.toFixed(2)),
        monthlyPnl: Number(monthlyPnl.toFixed(2)),
        winRate,
        totalTrades,
        wonTrades,
        lostTrades,
        equityCurve,
      },
      dbContracts: dbContracts.map((c) => ({
        id: c.id,
        contractId: c.contractId,
        symbol: c.symbol,
        contractType: c.contractType,
        accountType: c.accountType,
        currency: c.currency,
        buyPrice: Number(c.buyPrice),
        payout: c.payout ? Number(c.payout) : null,
        sellPrice: c.sellPrice ? Number(c.sellPrice) : null,
        profit: c.profit ? Number(c.profit) : null,
        status: c.status,
        isAutomated: c.isAutomated,
        purchaseTime: c.purchaseTime,
        sellTime: c.sellTime,
      })),
    });
  } catch (err) {
    if (err instanceof AuthError) return jsonError(err.message, err.status);
    return jsonError((err as Error).message || "Failed to load portfolio", 500);
  }
}
