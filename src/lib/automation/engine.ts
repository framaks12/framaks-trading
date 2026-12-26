import { AccountType, NotificationCategory, Prisma, Severity, StrategyLogLevel } from "@prisma/client";
import { prisma } from "@/lib/db";
import { derivManager } from "@/lib/deriv/manager";
import {
  calculateBollingerBands,
  calculateEMA,
  calculateMACD,
  calculateRSI,
} from "@/lib/indicators";
import { createNotification, logAudit } from "@/lib/session-core";

export interface EntryRuleConfig {
  type: "EMA_CROSS" | "RSI_THRESHOLD" | "BOLLINGER_BREAKOUT" | "MACD_CROSS";
  direction: "CALL" | "PUT" | "MULTUP" | "MULTDOWN";
  fastPeriod?: number;
  slowPeriod?: number;
  rsiPeriod?: number;
  rsiOverbought?: number;
  rsiOversold?: number;
  bbPeriod?: number;
  bbStdDev?: number;
  cooldownSec?: number;
}

class AutomationEngine {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private evaluating = false;

  start() {
    if (this.running) return;
    this.running = true;
    this.timer = setInterval(() => {
      this.tick().catch((err) => {
        console.error("[AutomationEngine] tick error:", err);
      });
    }, 15000);
    console.log("[AutomationEngine] Started (15s evaluation loop)");
  }

  stop() {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async emergencyStopAll(userId?: string, actorRole?: string) {
    const where = userId ? { userId, isActive: true } : { isActive: true };
    const activeStrategies = await prisma.automatedStrategy.findMany({ where });
    if (activeStrategies.length === 0) return { stoppedCount: 0 };

    await prisma.automatedStrategy.updateMany({
      where,
      data: { isActive: false },
    });

    for (const s of activeStrategies) {
      await prisma.strategyExecutionLog.create({
        data: {
          strategyId: s.id,
          userId: s.userId,
          level: StrategyLogLevel.RISK_BLOCK,
          message: "EMERGENCY STOP ALL TRADING activated — strategy halted immediately.",
        },
      });
      await createNotification({
        userId: s.userId,
        category: NotificationCategory.STRATEGY,
        severity: Severity.WARNING,
        title: "Emergency Stop Activated",
        message: `Automated strategy "${s.name}" (${s.symbol}) was halted immediately.`,
      });
      derivManager.emit("userEvent", {
        userId: s.userId,
        type: "automation_stopped",
        payload: { strategyId: s.id, reason: "EMERGENCY_STOP" },
      });
    }

    await logAudit({
      userId: userId || null,
      actorRole: actorRole || "USER",
      action: "AUTOMATION_EMERGENCY_STOP",
      resource: "AutomatedStrategy",
      details: { stoppedCount: activeStrategies.length, scope: userId ? "user" : "global" },
    });

    return { stoppedCount: activeStrategies.length };
  }

  private async isGlobalAutomationEnabled(): Promise<{
    automationEnabled: boolean;
    realTradingEnabled: boolean;
  }> {
    const settings = await prisma.platformSetting.findMany({
      where: {
        key: { in: ["automated_trading_enabled", "real_trading_enabled", "maintenance_mode"] },
      },
    });
    const map = new Map(settings.map((s) => [s.key, s.valueJson as { enabled?: boolean }]));
    const maintenance = map.get("maintenance_mode")?.enabled === true;
    return {
      automationEnabled: !maintenance && map.get("automated_trading_enabled")?.enabled !== false,
      realTradingEnabled: !maintenance && map.get("real_trading_enabled")?.enabled !== false,
    };
  }

  async tick() {
    if (this.evaluating) return;
    this.evaluating = true;
    try {
      const { automationEnabled, realTradingEnabled } = await this.isGlobalAutomationEnabled();
      if (!automationEnabled) return;

      const health = derivManager.getHealthSnapshot();
      if (health.publicWsStatus === "ERROR") {
        // Do not execute automated trades when API connectivity is uncertain
        return;
      }

      const strategies = await prisma.automatedStrategy.findMany({
        where: { isActive: true, isAuthorized: true },
      });

      const now = new Date();
      const todayKey = now.toISOString().slice(0, 10);
      const currentUtcHour = now.getUTCHours();

      for (const strategy of strategies) {
        if (strategy.accountType === AccountType.REAL && !realTradingEnabled) {
          continue;
        }
        await this.evaluateStrategy(strategy.id, todayKey, currentUtcHour).catch(
          async (err) => {
            await prisma.strategyExecutionLog
              .create({
                data: {
                  strategyId: strategy.id,
                  userId: strategy.userId,
                  level: StrategyLogLevel.ERROR,
                  message: `Evaluation error: ${(err as Error).message}`,
                },
              })
              .catch(() => {});
          }
        );
      }
    } finally {
      this.evaluating = false;
    }
  }

  async evaluateStrategy(strategyId: string, todayKey: string, currentUtcHour: number) {
    let strategy = await prisma.automatedStrategy.findUnique({
      where: { id: strategyId },
    });
    if (!strategy || !strategy.isActive || !strategy.isAuthorized) return;

    // Daily counter reset at UTC midnight
    if (strategy.dailyResetDate !== todayKey) {
      strategy = await prisma.automatedStrategy.update({
        where: { id: strategy.id },
        data: {
          dailyTradesCount: 0,
          dailyLossAmount: 0,
          dailyResetDate: todayKey,
        },
      });
    }

    // Trading schedule check
    const inSchedule =
      strategy.scheduleStartHour <= strategy.scheduleEndHour
        ? currentUtcHour >= strategy.scheduleStartHour &&
          currentUtcHour <= strategy.scheduleEndHour
        : currentUtcHour >= strategy.scheduleStartHour ||
          currentUtcHour <= strategy.scheduleEndHour;

    if (!inSchedule) return;

    // Strict daily risk limits
    const maxDailyLoss = Number(strategy.maxDailyLoss);
    const currentLoss = Number(strategy.dailyLossAmount);
    if (currentLoss >= maxDailyLoss) {
      await prisma.automatedStrategy.update({
        where: { id: strategy.id },
        data: { isActive: false, lastEvaluatedAt: new Date() },
      });
      await prisma.strategyExecutionLog.create({
        data: {
          strategyId: strategy.id,
          userId: strategy.userId,
          level: StrategyLogLevel.RISK_BLOCK,
          message: `Daily loss limit reached (${currentLoss.toFixed(2)} >= ${maxDailyLoss.toFixed(2)}). Strategy automatically paused.`,
        },
      });
      await createNotification({
        userId: strategy.userId,
        category: NotificationCategory.STRATEGY,
        severity: Severity.WARNING,
        title: `Risk Limit Reached: ${strategy.name}`,
        message: `Strategy paused after reaching daily loss limit (${currentLoss.toFixed(2)}).`,
      });
      return;
    }

    if (strategy.dailyTradesCount >= strategy.maxDailyTrades) {
      await prisma.automatedStrategy.update({
        where: { id: strategy.id },
        data: { lastEvaluatedAt: new Date() },
      });
      return;
    }

    const rule = strategy.entryRuleJson as unknown as EntryRuleConfig;
    const cooldownMs = Math.max(30, Number(rule.cooldownSec || 60)) * 1000;
    if (
      strategy.lastExecutedAt &&
      Date.now() - strategy.lastExecutedAt.getTime() < cooldownMs
    ) {
      return;
    }

    // Verify account & Deriv authorization before fetching signal
    const account = await prisma.derivAccount.findUnique({
      where: {
        userId_derivAccountId: {
          userId: strategy.userId,
          derivAccountId: strategy.derivAccountId,
        },
      },
      include: { connection: true },
    });

    if (!account || account.connection.status !== "CONNECTED") {
      await prisma.automatedStrategy.update({
        where: { id: strategy.id },
        data: { isActive: false },
      });
      await prisma.strategyExecutionLog.create({
        data: {
          strategyId: strategy.id,
          userId: strategy.userId,
          level: StrategyLogLevel.RISK_BLOCK,
          message: "Deriv account authorization inactive or uncertain. Strategy paused for safety.",
        },
      });
      return;
    }

    const stake = Number(strategy.stake);
    if (Number(account.balance) < stake) {
      await prisma.strategyExecutionLog.create({
        data: {
          strategyId: strategy.id,
          userId: strategy.userId,
          level: StrategyLogLevel.RISK_BLOCK,
          message: `Insufficient balance (${Number(account.balance).toFixed(2)} ${account.currency}) for stake ${stake.toFixed(2)}.`,
        },
      });
      return;
    }

    // Fetch live Deriv candles
    const history = await derivManager.getTicksHistory({
      symbol: strategy.symbol,
      style: "candles",
      granularity: strategy.timeframe || 60,
      count: 100,
    });
    const candles = (history.candles || []).map((c) => ({
      time: c.epoch,
      close: c.close,
    }));
    if (candles.length < 35) return;

    const signal = this.computeSignal(candles, rule);
    await prisma.automatedStrategy.update({
      where: { id: strategy.id },
      data: { lastEvaluatedAt: new Date() },
    });

    if (!signal.triggered) return;

    await prisma.strategyExecutionLog.create({
      data: {
        strategyId: strategy.id,
        userId: strategy.userId,
        level: StrategyLogLevel.SIGNAL,
        message: signal.reason,
        signalDataJson: signal.metrics as Prisma.InputJsonValue,
      },
    });

    // Re-check strategy active status right before executing real Deriv order
    const freshCheck = await prisma.automatedStrategy.findUnique({
      where: { id: strategy.id },
    });
    if (!freshCheck || !freshCheck.isActive || !freshCheck.isAuthorized) return;

    // Request real Deriv proposal & execute authorized buy
    const isMultiplier =
      strategy.contractType === "MULTUP" || strategy.contractType === "MULTDOWN";

    const proposal = await derivManager.getProposal(
      strategy.userId,
      strategy.derivAccountId,
      {
        amount: stake,
        basis: "stake",
        contract_type: strategy.contractType,
        currency: account.currency,
        underlying_symbol: strategy.symbol,
        ...(isMultiplier
          ? {
              multiplier: strategy.multiplier || 10,
              limit_order: {
                ...(strategy.stopLoss ? { stop_loss: Number(strategy.stopLoss) } : {}),
                ...(strategy.takeProfit ? { take_profit: Number(strategy.takeProfit) } : {}),
              },
            }
          : {
              duration: strategy.duration,
              duration_unit: strategy.durationUnit as "t" | "s" | "m" | "h" | "d",
            }),
      }
    );

    const { buy } = await derivManager.buyContract({
      userId: strategy.userId,
      derivAccountId: strategy.derivAccountId,
      proposalId: proposal.id,
      maxPrice: Number((proposal.ask_price * 1.02).toFixed(2)),
      symbol: strategy.symbol,
      contractType: strategy.contractType,
      duration: isMultiplier ? undefined : strategy.duration,
      durationUnit: isMultiplier ? undefined : strategy.durationUnit,
      currency: account.currency,
      stake,
      isAutomated: true,
      strategyId: strategy.id,
    });

    await prisma.automatedStrategy.update({
      where: { id: strategy.id },
      data: {
        dailyTradesCount: { increment: 1 },
        lastExecutedAt: new Date(),
      },
    });

    await prisma.strategyExecutionLog.create({
      data: {
        strategyId: strategy.id,
        userId: strategy.userId,
        level: StrategyLogLevel.TRADE,
        message: `[AUTOMATED] Bought ${strategy.contractType} on ${strategy.symbol} (Contract #${buy.contract_id}, Price: ${buy.buy_price} ${account.currency}).`,
        contractId: String(buy.contract_id),
        signalDataJson: { ...signal.metrics, proposalId: proposal.id } as Prisma.InputJsonValue,
      },
    });
  }

  computeSignal(
    candles: { time: number; close: number }[],
    rule: EntryRuleConfig
  ): { triggered: boolean; reason: string; metrics: Record<string, number> } {
    const bullish = rule.direction === "CALL" || rule.direction === "MULTUP";

    if (rule.type === "EMA_CROSS") {
      const fastP = rule.fastPeriod || 9;
      const slowP = rule.slowPeriod || 21;
      const fast = calculateEMA(candles, fastP);
      const slow = calculateEMA(candles, slowP);
      if (fast.length < 2 || slow.length < 2) {
        return { triggered: false, reason: "Insufficient bars", metrics: {} };
      }
      const fNow = fast[fast.length - 1].value;
      const fPrev = fast[fast.length - 2].value;
      const sNow = slow[slow.length - 1].value;
      const sPrev = slow[slow.length - 2].value;

      const crossUp = fPrev <= sPrev && fNow > sNow;
      const crossDown = fPrev >= sPrev && fNow < sNow;
      const triggered = bullish ? crossUp : crossDown;
      return {
        triggered,
        reason: triggered
          ? `EMA(${fastP}/${slowP}) ${bullish ? "bullish" : "bearish"} crossover (${fNow.toFixed(4)} vs ${sNow.toFixed(4)})`
          : "No crossover",
        metrics: { fastEma: fNow, slowEma: sNow },
      };
    }

    if (rule.type === "RSI_THRESHOLD") {
      const period = rule.rsiPeriod || 14;
      const oversold = rule.rsiOversold || 30;
      const overbought = rule.rsiOverbought || 70;
      const rsi = calculateRSI(candles, period);
      if (rsi.length === 0) {
        return { triggered: false, reason: "Insufficient bars", metrics: {} };
      }
      const latest = rsi[rsi.length - 1].value;
      const triggered = bullish ? latest <= oversold : latest >= overbought;
      return {
        triggered,
        reason: triggered
          ? `RSI(${period}) at ${latest.toFixed(2)} crossed ${bullish ? `oversold <= ${oversold}` : `overbought >= ${overbought}`}`
          : "RSI neutral",
        metrics: { rsi: latest },
      };
    }

    if (rule.type === "BOLLINGER_BREAKOUT") {
      const period = rule.bbPeriod || 20;
      const stdDev = rule.bbStdDev || 2;
      const bb = calculateBollingerBands(candles, period, stdDev);
      if (bb.length === 0) {
        return { triggered: false, reason: "Insufficient bars", metrics: {} };
      }
      const latestBb = bb[bb.length - 1];
      const price = candles[candles.length - 1].close;
      const triggered = bullish ? price <= latestBb.lower : price >= latestBb.upper;
      return {
        triggered,
        reason: triggered
          ? `Price ${price} touched Bollinger ${bullish ? "Lower" : "Upper"} Band (${bullish ? latestBb.lower : latestBb.upper})`
          : "Inside Bollinger Bands",
        metrics: { price, upper: latestBb.upper, lower: latestBb.lower },
      };
    }

    // MACD_CROSS
    const macd = calculateMACD(candles, 12, 26, 9);
    if (macd.length < 2) {
      return { triggered: false, reason: "Insufficient bars", metrics: {} };
    }
    const nowM = macd[macd.length - 1];
    const prevM = macd[macd.length - 2];
    const crossUp = prevM.macd <= prevM.signal && nowM.macd > nowM.signal;
    const crossDown = prevM.macd >= prevM.signal && nowM.macd < nowM.signal;
    const triggered = bullish ? crossUp : crossDown;
    return {
      triggered,
      reason: triggered
        ? `MACD ${bullish ? "bullish" : "bearish"} signal crossover (hist ${nowM.histogram.toFixed(5)})`
        : "No MACD crossover",
      metrics: { macd: nowM.macd, signal: nowM.signal, histogram: nowM.histogram },
    };
  }
}

const globalForEngine = globalThis as unknown as {
  automationEngine: AutomationEngine | undefined;
};

export const automationEngine =
  globalForEngine.automationEngine ?? new AutomationEngine();

globalForEngine.automationEngine = automationEngine;
