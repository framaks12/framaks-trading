"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Bot,
  OctagonAlert,
  Pause,
  Play,
  Plus,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { useApp } from "@/components/providers/AppProvider";

interface StrategyRow {
  id: string;
  name: string;
  description: string | null;
  derivAccountId: string;
  accountType: "DEMO" | "REAL";
  symbol: string;
  contractType: string;
  timeframe: number;
  stake: number;
  duration: number;
  durationUnit: string;
  multiplier: number | null;
  entryRule: {
    type: string;
    direction: string;
    fastPeriod?: number;
    slowPeriod?: number;
    rsiPeriod?: number;
    rsiOversold?: number;
    rsiOverbought?: number;
    cooldownSec?: number;
  };
  stopLoss: number | null;
  takeProfit: number | null;
  maxDailyLoss: number;
  maxDailyTrades: number;
  dailyTradesCount: number;
  dailyLossAmount: number;
  scheduleStartHour: number;
  scheduleEndHour: number;
  isAuthorized: boolean;
  isActive: boolean;
  lastEvaluatedAt: string | null;
  lastExecutedAt: string | null;
  stats: {
    totalTrades: number;
    won: number;
    winRate: number;
    netPnl: number;
  };
}

interface LogRow {
  id: string;
  strategyName: string;
  symbol: string;
  accountType: string;
  level: string;
  message: string;
  contractId: string | null;
  profit: number | null;
  createdAt: string;
}

export default function AutomationPage() {
  const { accounts, activeAccount, emergencyStopAll, pushToast, refreshSession } =
    useApp();

  const [strategies, setStrategies] = useState<StrategyRow[]>([]);
  const [logs, setLogs] = useState<LogRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);

  // Create Strategy Form
  const [name, setName] = useState("Volatility 100 EMA Momentum");
  const [derivAccountId, setDerivAccountId] = useState("");
  const [symbol, setSymbol] = useState("1HZ100V");
  const [ruleType, setRuleType] = useState<
    "EMA_CROSS" | "RSI_THRESHOLD" | "BOLLINGER_BREAKOUT" | "MACD_CROSS"
  >("EMA_CROSS");
  const [contractType, setContractType] = useState<"CALL" | "PUT" | "MULTUP" | "MULTDOWN">("CALL");
  const [timeframe, setTimeframe] = useState(60);
  const [stake, setStake] = useState("1");
  const [duration, setDuration] = useState("5");
  const [durationUnit, setDurationUnit] = useState<"t" | "s" | "m">("t");
  const [maxDailyLoss, setMaxDailyLoss] = useState("5");
  const [maxDailyTrades, setMaxDailyTrades] = useState("10");
  const [scheduleStartHour, setScheduleStartHour] = useState("0");
  const [scheduleEndHour, setScheduleEndHour] = useState("23");
  const [stopLoss, setStopLoss] = useState("");
  const [takeProfit, setTakeProfit] = useState("");
  const [authorized, setAuthorized] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!derivAccountId && activeAccount) {
      setDerivAccountId(activeAccount.derivAccountId);
    }
  }, [activeAccount, derivAccountId]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/strategies", { cache: "no-store" });
      if (res.ok) {
        const d = await res.json();
        setStrategies(d.strategies || []);
        setLogs(d.logs || []);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const createStrategy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!derivAccountId) {
      pushToast({
        title: "Connect Deriv First",
        message: "Select a connected Deriv account before creating a strategy.",
        severity: "ERROR",
      });
      return;
    }
    setSaving(true);
    try {
      const res = await fetch("/api/strategies", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          derivAccountId,
          symbol,
          contractType,
          timeframe,
          stake: Number(stake),
          duration: Number(duration),
          durationUnit,
          multiplier: contractType.startsWith("MULT") ? 10 : null,
          entryRule: {
            type: ruleType,
            direction: contractType,
            fastPeriod: 9,
            slowPeriod: 21,
            rsiPeriod: 14,
            rsiOversold: 30,
            rsiOverbought: 70,
            cooldownSec: 60,
          },
          stopLoss: Number(stopLoss) > 0 ? Number(stopLoss) : null,
          takeProfit: Number(takeProfit) > 0 ? Number(takeProfit) : null,
          maxDailyLoss: Number(maxDailyLoss),
          maxDailyTrades: Number(maxDailyTrades),
          scheduleStartHour: Number(scheduleStartHour),
          scheduleEndHour: Number(scheduleEndHour),
          explicitUserAuthorization: authorized,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        pushToast({ title: "Creation Failed", message: data.error, severity: "ERROR" });
      } else {
        setShowCreate(false);
        setAuthorized(false);
        pushToast({
          title: "Strategy Created (Paused)",
          message: "Review your parameters and click Activate when ready.",
          severity: "SUCCESS",
        });
        await load();
      }
    } finally {
      setSaving(false);
    }
  };

  const toggleStrategy = async (s: StrategyRow) => {
    const nextActive = !s.isActive;
    if (nextActive && !s.isAuthorized) {
      const ok = window.confirm(
        `Authorize automated execution for "${s.name}" on ${s.accountType} account ${s.derivAccountId}? Automated trading involves financial risk and does not guarantee profits.`
      );
      if (!ok) return;
    }
    const res = await fetch("/api/strategies", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: s.id,
        isAuthorized: true,
        isActive: nextActive,
      }),
    });
    const d = await res.json();
    if (!res.ok) {
      pushToast({ title: "Toggle Failed", message: d.error, severity: "ERROR" });
    } else {
      await load();
      await refreshSession();
    }
  };

  const deleteStrategy = async (id: string) => {
    if (!window.confirm("Delete this automated strategy?")) return;
    await fetch(`/api/strategies?id=${encodeURIComponent(id)}`, { method: "DELETE" });
    await load();
    await refreshSession();
  };

  return (
    <AppShell>
      <div className="space-y-5">
        {/* Header + Emergency Stop All */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold tracking-tight">Automated Trading Strategies</h1>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              Indicator-driven Deriv execution with strict daily loss caps, schedules, and mandatory user authorization.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              id="emergency-stop-all-btn"
              onClick={async () => {
                await emergencyStopAll();
                await load();
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-bold shadow"
            >
              <OctagonAlert className="w-4 h-4" />
              EMERGENCY STOP ALL TRADING
            </button>
            <button
              onClick={() => setShowCreate((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold"
            >
              <Plus className="w-4 h-4" />
              New Strategy
            </button>
          </div>
        </div>

        {/* Strict Risk Warning */}
        <div className="surface-card p-3.5 border-l-4 border-l-amber-500 flex items-start gap-3 text-xs">
          <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <p className="text-[var(--text-secondary)] leading-relaxed">
            <strong className="text-[var(--text-primary)]">Automated Trading Risk Notice:</strong>{" "}
            Automated strategies execute real authorized Deriv orders strictly when live market indicators match your rules. No strategy guarantees profits. Always test thoroughly on a <strong>DEMO</strong> account before authorizing a Real account. Strategies automatically halt if Deriv connectivity or authorization is uncertain or if daily loss limits are reached.
          </p>
        </div>

        {/* Strategy Builder Form */}
        {showCreate && (
          <form onSubmit={createStrategy} className="surface-card p-5 space-y-4">
            <h2 className="text-sm font-semibold">Configure New Automated Strategy</h2>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label className="block text-[11px] text-[var(--text-secondary)] mb-1">Strategy Name</label>
                <input required value={name} onChange={(e) => setName(e.target.value)} className="input-field w-full" />
              </div>
              <div>
                <label className="block text-[11px] text-[var(--text-secondary)] mb-1">Target Deriv Account (Demo Recommended)</label>
                <select
                  required
                  value={derivAccountId}
                  onChange={(e) => setDerivAccountId(e.target.value)}
                  className="input-field w-full text-xs"
                >
                  <option value="">Select account...</option>
                  {accounts.map((a) => (
                    <option key={a.derivAccountId} value={a.derivAccountId}>
                      [{a.accountType}] {a.derivAccountId} — {a.balance.toFixed(2)} {a.currency}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-[var(--text-secondary)] mb-1">Instrument Symbol</label>
                <select value={symbol} onChange={(e) => setSymbol(e.target.value)} className="input-field w-full text-xs">
                  <option value="1HZ100V">Volatility 100 (1s) — 1HZ100V</option>
                  <option value="1HZ50V">Volatility 50 (1s) — 1HZ50V</option>
                  <option value="R_100">Volatility 100 — R_100</option>
                  <option value="R_75">Volatility 75 — R_75</option>
                  <option value="cryBTCUSD">BTC/USD — cryBTCUSD</option>
                  <option value="frxEURUSD">EUR/USD — frxEURUSD</option>
                </select>
              </div>

              <div>
                <label className="block text-[11px] text-[var(--text-secondary)] mb-1">Entry Indicator Rule</label>
                <select
                  value={ruleType}
                  onChange={(e) =>
                    setRuleType(
                      e.target.value as
                        | "EMA_CROSS"
                        | "RSI_THRESHOLD"
                        | "BOLLINGER_BREAKOUT"
                        | "MACD_CROSS"
                    )
                  }
                  className="input-field w-full text-xs"
                >
                  <option value="EMA_CROSS">EMA (9 / 21) Crossover</option>
                  <option value="RSI_THRESHOLD">RSI (14) Oversold / Overbought</option>
                  <option value="BOLLINGER_BREAKOUT">Bollinger Bands (20, 2) Touch</option>
                  <option value="MACD_CROSS">MACD (12, 26, 9) Signal Crossover</option>
                </select>
              </div>

              <div>
                <label className="block text-[11px] text-[var(--text-secondary)] mb-1">Contract Direction</label>
                <select
                  value={contractType}
                  onChange={(e) =>
                    setContractType(e.target.value as "CALL" | "PUT" | "MULTUP" | "MULTDOWN")
                  }
                  className="input-field w-full text-xs"
                >
                  <option value="CALL">Rise (CALL)</option>
                  <option value="PUT">Fall (PUT)</option>
                  <option value="MULTUP">Multiplier Up (MULTUP)</option>
                  <option value="MULTDOWN">Multiplier Down (MULTDOWN)</option>
                </select>
              </div>

              <div>
                <label className="block text-[11px] text-[var(--text-secondary)] mb-1">Candle Timeframe</label>
                <select value={timeframe} onChange={(e) => setTimeframe(Number(e.target.value))} className="input-field w-full text-xs">
                  <option value={60}>1 Minute (60s)</option>
                  <option value={300}>5 Minutes (300s)</option>
                  <option value={900}>15 Minutes (900s)</option>
                  <option value={3600}>1 Hour (3600s)</option>
                </select>
              </div>

              <div>
                <label className="block text-[11px] text-[var(--text-secondary)] mb-1">Stake per Trade</label>
                <input type="number" step="0.01" min="0.35" required value={stake} onChange={(e) => setStake(e.target.value)} className="input-field w-full font-mono-num" />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] text-[var(--text-secondary)] mb-1">Duration</label>
                  <input type="number" min="1" value={duration} onChange={(e) => setDuration(e.target.value)} className="input-field w-full font-mono-num" />
                </div>
                <div>
                  <label className="block text-[11px] text-[var(--text-secondary)] mb-1">Unit</label>
                  <select value={durationUnit} onChange={(e) => setDurationUnit(e.target.value as "t" | "s" | "m")} className="input-field w-full text-xs">
                    <option value="t">Ticks</option>
                    <option value="s">Seconds</option>
                    <option value="m">Minutes</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-[11px] text-[var(--text-secondary)] mb-1">Max Daily Loss Limit</label>
                <input type="number" step="0.5" min="0.5" required value={maxDailyLoss} onChange={(e) => setMaxDailyLoss(e.target.value)} className="input-field w-full font-mono-num" />
              </div>

              <div>
                <label className="block text-[11px] text-[var(--text-secondary)] mb-1">Max Daily Trades</label>
                <input type="number" min="1" max="500" required value={maxDailyTrades} onChange={(e) => setMaxDailyTrades(e.target.value)} className="input-field w-full font-mono-num" />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] text-[var(--text-secondary)] mb-1">Start Hour (UTC)</label>
                  <input type="number" min="0" max="23" value={scheduleStartHour} onChange={(e) => setScheduleStartHour(e.target.value)} className="input-field w-full font-mono-num" />
                </div>
                <div>
                  <label className="block text-[11px] text-[var(--text-secondary)] mb-1">End Hour (UTC)</label>
                  <input type="number" min="0" max="23" value={scheduleEndHour} onChange={(e) => setScheduleEndHour(e.target.value)} className="input-field w-full font-mono-num" />
                </div>
              </div>

              {contractType.startsWith("MULT") && (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] text-[var(--text-secondary)] mb-1">Stop Loss</label>
                    <input type="number" step="0.5" value={stopLoss} onChange={(e) => setStopLoss(e.target.value)} className="input-field w-full font-mono-num" />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[var(--text-secondary)] mb-1">Take Profit</label>
                    <input type="number" step="0.5" value={takeProfit} onChange={(e) => setTakeProfit(e.target.value)} className="input-field w-full font-mono-num" />
                  </div>
                </div>
              )}
            </div>

            <label className="flex items-start gap-2 text-xs text-[var(--text-secondary)] cursor-pointer pt-2 border-t border-[var(--border-subtle)]">
              <input
                type="checkbox"
                checked={authorized}
                onChange={(e) => setAuthorized(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                I explicitly authorize Framaks Trading to submit automated Deriv orders on the selected account strictly within the configured stake, daily trade, and daily loss limits above.
              </span>
            </label>

            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowCreate(false)} className="px-4 py-2 rounded-lg border border-[var(--border-strong)] text-xs">
                Cancel
              </button>
              <button type="submit" disabled={saving} className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold">
                {saving ? "Saving..." : "Save Strategy"}
              </button>
            </div>
          </form>
        )}

        {/* Configured Strategies List */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {strategies.map((s) => (
            <div key={s.id} className="surface-card p-4 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <Bot className={`w-4 h-4 ${s.isActive ? "text-emerald-400" : "text-[var(--text-muted)]"}`} />
                    <h3 className="text-sm font-semibold">{s.name}</h3>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                        s.accountType === "REAL"
                          ? "bg-amber-500/20 text-amber-400"
                          : "bg-emerald-500/20 text-emerald-400"
                      }`}
                    >
                      {s.accountType}
                    </span>
                  </div>
                  <p className="text-[11px] text-[var(--text-muted)] font-mono-num mt-0.5">
                    {s.symbol} · {s.contractType} · {s.entryRule.type} · {s.derivAccountId}
                  </p>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    onClick={() => toggleStrategy(s)}
                    className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-xs font-semibold ${
                      s.isActive
                        ? "bg-amber-500/20 text-amber-400 hover:bg-amber-500/30"
                        : "bg-emerald-500/20 text-emerald-400 hover:bg-emerald-500/30"
                    }`}
                  >
                    {s.isActive ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                    {s.isActive ? "Pause" : "Activate"}
                  </button>
                  <button
                    onClick={() => deleteStrategy(s.id)}
                    className="p-1.5 rounded-md text-[var(--text-muted)] hover:text-red-400 hover:bg-red-500/10"
                    title="Delete strategy"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-4 gap-2 surface-elevated p-2.5 text-[11px]">
                <div>
                  <div className="text-[var(--text-muted)]">Stake</div>
                  <div className="font-mono-num font-semibold">{s.stake.toFixed(2)}</div>
                </div>
                <div>
                  <div className="text-[var(--text-muted)]">Daily Trades</div>
                  <div className="font-mono-num font-semibold">
                    {s.dailyTradesCount}/{s.maxDailyTrades}
                  </div>
                </div>
                <div>
                  <div className="text-[var(--text-muted)]">Daily Loss</div>
                  <div className="font-mono-num font-semibold">
                    {s.dailyLossAmount.toFixed(2)}/{s.maxDailyLoss.toFixed(2)}
                  </div>
                </div>
                <div>
                  <div className="text-[var(--text-muted)]">Net P&L</div>
                  <div
                    className={`font-mono-num font-semibold ${
                      s.stats.netPnl >= 0 ? "text-emerald-400" : "text-red-400"
                    }`}
                  >
                    {s.stats.netPnl >= 0 ? "+" : ""}
                    {s.stats.netPnl.toFixed(2)}
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                <span>
                  Schedule: {String(s.scheduleStartHour).padStart(2, "0")}:00–
                  {String(s.scheduleEndHour).padStart(2, "0")}:59 UTC
                </span>
                <span>
                  Win Rate: {s.stats.winRate}% ({s.stats.totalTrades} trades)
                </span>
              </div>
            </div>
          ))}

          {!loading && strategies.length === 0 && (
            <div className="lg:col-span-2 surface-card p-8 text-center text-xs text-[var(--text-muted)]">
              No automated strategies configured yet. Click &ldquo;New Strategy&rdquo; to create your first risk-guarded strategy.
            </div>
          )}
        </div>

        {/* Real-time Execution Logs */}
        <div className="surface-card p-4">
          <h2 className="text-sm font-semibold mb-3">Strategy Execution &amp; Risk Logs</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-[11px] text-[var(--text-muted)] border-b border-[var(--border-subtle)]">
                  <th className="pb-2">Time</th>
                  <th className="pb-2">Strategy</th>
                  <th className="pb-2">Level</th>
                  <th className="pb-2">Message</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {logs.map((l) => (
                  <tr key={l.id}>
                    <td className="py-2 font-mono-num text-[var(--text-secondary)] whitespace-nowrap pr-3">
                      {new Date(l.createdAt).toLocaleString()}
                    </td>
                    <td className="py-2 font-medium whitespace-nowrap pr-3">
                      {l.strategyName} ({l.accountType})
                    </td>
                    <td className="py-2 pr-3">
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                          l.level === "TRADE"
                            ? "bg-emerald-500/20 text-emerald-400"
                            : l.level === "RISK_BLOCK"
                            ? "bg-amber-500/20 text-amber-400"
                            : l.level === "ERROR"
                            ? "bg-red-500/20 text-red-400"
                            : "bg-sky-500/15 text-sky-400"
                        }`}
                      >
                        {l.level}
                      </span>
                    </td>
                    <td className="py-2 text-[var(--text-secondary)]">{l.message}</td>
                  </tr>
                ))}
                {logs.length === 0 && (
                  <tr>
                    <td colSpan={4} className="py-6 text-center text-[var(--text-muted)]">
                      No strategy execution events yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </AppShell>
  );
}
