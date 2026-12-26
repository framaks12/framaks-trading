"use client";

import React, { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import {
  Activity,
  ArrowUpRight,
  ArrowDownRight,
  BarChart3,
  Briefcase,
  RefreshCw,
  TrendingUp,
  Wallet,
  AlertTriangle,
  Bot,
  Megaphone,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { useApp } from "@/components/providers/AppProvider";

interface PortfolioPayload {
  connected: boolean;
  account: {
    derivAccountId: string;
    accountType: "DEMO" | "REAL";
    currency: string;
    balance: number;
    status: string;
  } | null;
  openPositions: Record<string, unknown>[];
  profitTable: {
    contract_id: number;
    contract_type: string;
    underlying_symbol?: string;
    buy_price: number;
    sell_price: number;
    profit: number;
    purchase_time: number;
    sell_time: number;
    isAutomated?: boolean;
  }[];
  statement: {
    transaction_id: number;
    action_type: string;
    amount: number;
    balance_after: number;
    longcode?: string;
    transaction_time: number;
  }[];
  performance: {
    totalPnl: number;
    dailyPnl: number;
    weeklyPnl: number;
    monthlyPnl: number;
    winRate: number;
    totalTrades: number;
    wonTrades: number;
    lostTrades: number;
    equityCurve: { time: number; cumulativePnl: number; tradePnl: number }[];
  };
}

const WATCHLIST = [
  { symbol: "1HZ100V", name: "Volatility 100 (1s)", market: "Synthetics" },
  { symbol: "1HZ50V", name: "Volatility 50 (1s)", market: "Synthetics" },
  { symbol: "R_100", name: "Volatility 100", market: "Synthetics" },
  { symbol: "R_75", name: "Volatility 75", market: "Synthetics" },
  { symbol: "cryBTCUSD", name: "BTC / USD", market: "Crypto" },
  { symbol: "frxEURUSD", name: "EUR / USD", market: "Forex" },
];

export default function DashboardPage() {
  const {
    activeAccount,
    accounts,
    ticks,
    liveOpenContracts,
    subscribeSymbol,
    unsubscribeSymbol,
    announcements,
    activeStrategiesCount,
    wsConnected,
  } = useApp();

  const [portfolio, setPortfolio] = useState<PortfolioPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = activeAccount
        ? `?derivAccountId=${encodeURIComponent(activeAccount.derivAccountId)}&limit=50`
        : "";
      const res = await fetch(`/api/deriv/portfolio${qs}`, { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Failed to load dashboard data");
      } else {
        setPortfolio(data);
      }
    } catch {
      setError("Network error loading dashboard");
    } finally {
      setLoading(false);
    }
  }, [activeAccount]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  useEffect(() => {
    for (const w of WATCHLIST) subscribeSymbol(w.symbol);
    return () => {
      for (const w of WATCHLIST) unsubscribeSymbol(w.symbol);
    };
  }, [subscribeSymbol, unsubscribeSymbol]);

  const currency = activeAccount?.currency || portfolio?.account?.currency || "USD";
  const balance = activeAccount?.balance ?? portfolio?.account?.balance ?? 0;
  const openCount = Math.max(
    portfolio?.openPositions?.length || 0,
    Object.values(liveOpenContracts).filter(
      (c) => c.is_sold !== 1 && c.is_expired !== 1 && c.status === "open"
    ).length
  );
  const perf = portfolio?.performance;

  const formatMoney = (val: number, signed = false) => {
    const sign = signed && val > 0 ? "+" : "";
    return `${sign}${val.toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })} ${currency}`;
  };

  // Build SVG equity curve path from real Deriv profit_table cumulative P&L
  const curve = perf?.equityCurve || [];
  let svgPath = "";
  if (curve.length >= 2) {
    const vals = curve.map((p) => p.cumulativePnl);
    const min = Math.min(0, ...vals);
    const max = Math.max(0.01, ...vals);
    const range = max - min || 1;
    svgPath = curve
      .map((p, i) => {
        const x = (i / (curve.length - 1)) * 100;
        const y = 100 - ((p.cumulativePnl - min) / range) * 86 - 7;
        return `${i === 0 ? "M" : "L"}${x.toFixed(2)},${y.toFixed(2)}`;
      })
      .join(" ");
  }

  return (
    <AppShell>
      <div className="space-y-5">
        {/* Top Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold tracking-tight">Trading Dashboard</h1>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              {activeAccount
                ? `Connected to ${activeAccount.accountType} account ${activeAccount.derivAccountId} · Official Deriv real-time data`
                : "Connect your Deriv account to view live balances, positions, and execution analytics."}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={loadDashboard}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-xs font-medium"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              Sync Deriv
            </button>
            <Link
              href="/terminal"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold"
            >
              <BarChart3 className="w-3.5 h-3.5" />
              Open Terminal
            </Link>
          </div>
        </div>

        {/* Active Announcements */}
        {announcements.length > 0 && (
          <div className="surface-card p-3.5 flex items-start gap-3 border-l-4 border-l-sky-500">
            <Megaphone className="w-4 h-4 text-sky-400 shrink-0 mt-0.5" />
            <div className="text-xs">
              <span className="font-semibold">{announcements[0].title}:</span>{" "}
              <span className="text-[var(--text-secondary)]">{announcements[0].body}</span>
            </div>
          </div>
        )}

        {/* Connect Prompt if No Deriv Account Connected */}
        {!activeAccount && !loading && (
          <div className="surface-card p-6 border-l-4 border-l-amber-500 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
              <div>
                <h2 className="text-sm font-semibold">No Deriv Account Connected</h2>
                <p className="text-xs text-[var(--text-secondary)] mt-1">
                  Authorize your Deriv Demo or Real account via OAuth 2.0 or a scoped Personal Access Token to load live balances, execute contracts, and track real portfolio history.
                </p>
              </div>
            </div>
            <Link
              href="/accounts"
              className="shrink-0 px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold"
            >
              Connect Deriv Account →
            </Link>
          </div>
        )}

        {error && (
          <div role="alert" className="p-3 rounded-lg bg-red-500/10 border border-red-500/30 text-red-400 text-xs">
            {error}
          </div>
        )}

        {/* KPI Cards Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="surface-card p-4">
            <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
              <span>Available Balance</span>
              <Wallet className="w-4 h-4 text-sky-400" />
            </div>
            <div className="mt-2 text-2xl font-bold font-mono-num tracking-tight">
              {loading && !activeAccount ? (
                <div className="h-7 w-32 bg-[var(--bg-elevated)] rounded animate-pulse" />
              ) : (
                formatMoney(balance)
              )}
            </div>
            <div className="mt-2 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
              <span>{activeAccount ? activeAccount.derivAccountId : "Not connected"}</span>
              {activeAccount && (
                <span
                  className={`px-1.5 py-0.5 rounded font-semibold ${
                    activeAccount.accountType === "REAL"
                      ? "bg-amber-500/20 text-amber-400"
                      : "bg-emerald-500/20 text-emerald-400"
                  }`}
                >
                  {activeAccount.accountType}
                </span>
              )}
            </div>
          </div>

          <div className="surface-card p-4">
            <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
              <span>Realized P&L (History)</span>
              <TrendingUp className="w-4 h-4 text-emerald-400" />
            </div>
            <div
              className={`mt-2 text-2xl font-bold font-mono-num tracking-tight ${
                (perf?.totalPnl || 0) >= 0 ? "text-emerald-400" : "text-red-400"
              }`}
            >
              {formatMoney(perf?.totalPnl || 0, true)}
            </div>
            <div className="mt-2 flex items-center gap-3 text-[11px] text-[var(--text-muted)] font-mono-num">
              <span>Win Rate: {perf?.winRate ?? 0}%</span>
              <span>Trades: {perf?.totalTrades ?? 0}</span>
            </div>
          </div>

          <div className="surface-card p-4">
            <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
              <span>Active Contracts</span>
              <Briefcase className="w-4 h-4 text-sky-400" />
            </div>
            <div className="mt-2 text-2xl font-bold font-mono-num tracking-tight">
              {openCount}
            </div>
            <div className="mt-2 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
              <span>Open positions on active account</span>
              <Link href="/portfolio" className="text-sky-400 hover:underline">
                View →
              </Link>
            </div>
          </div>

          <div className="surface-card p-4">
            <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
              <span>Active Bots & Accounts</span>
              <Bot className="w-4 h-4 text-sky-400" />
            </div>
            <div className="mt-2 text-2xl font-bold font-mono-num tracking-tight">
              {activeStrategiesCount}{" "}
              <span className="text-sm font-normal text-[var(--text-muted)]">
                active bots
              </span>
            </div>
            <div className="mt-2 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
              <span>{accounts.length} Deriv account(s) linked</span>
              <span>Feed: {wsConnected ? "Live" : "Syncing"}</span>
            </div>
          </div>
        </div>

        {/* Performance Breakdown + Live Market Watchlist */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          {/* Performance Metrics + Cumulative P&L Curve */}
          <div className="lg:col-span-2 surface-card p-5 flex flex-col justify-between">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h2 className="text-sm font-semibold">
                  Performance Overview ({activeAccount?.accountType || "Account"})
                </h2>
                <p className="text-[11px] text-[var(--text-muted)]">
                  Calculated strictly from official Deriv profit_table settlements
                </p>
              </div>
              <div className="grid grid-cols-3 gap-4 text-right">
                {[
                  { label: "24h P&L", val: perf?.dailyPnl || 0 },
                  { label: "7d P&L", val: perf?.weeklyPnl || 0 },
                  { label: "30d P&L", val: perf?.monthlyPnl || 0 },
                ].map((m) => (
                  <div key={m.label}>
                    <div className="text-[10px] text-[var(--text-muted)] uppercase">
                      {m.label}
                    </div>
                    <div
                      className={`text-xs font-mono-num font-semibold ${
                        m.val >= 0 ? "text-emerald-400" : "text-red-400"
                      }`}
                    >
                      {formatMoney(m.val, true)}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {curve.length >= 2 ? (
              <div className="h-48 w-full surface-elevated p-3">
                <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="w-full h-full">
                  <path
                    d={svgPath}
                    fill="none"
                    stroke={(perf?.totalPnl || 0) >= 0 ? "#10b981" : "#ef4444"}
                    strokeWidth="1.5"
                    vectorEffect="non-scaling-stroke"
                  />
                </svg>
              </div>
            ) : (
              <div className="h-48 surface-elevated flex items-center justify-center text-xs text-[var(--text-muted)] text-center px-4">
                Execute at least two settled trades on your connected Deriv account to plot your realized equity curve.
              </div>
            )}
          </div>

          {/* Live Market Watchlist */}
          <div className="surface-card p-5">
            <div className="flex items-center justify-between mb-3.5">
              <div className="flex items-center gap-2">
                <Activity className="w-4 h-4 text-emerald-400" />
                <h2 className="text-sm font-semibold">Live Market Prices</h2>
              </div>
              <span className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                Deriv WS
              </span>
            </div>
            <div className="divide-y divide-[var(--border-subtle)]">
              {WATCHLIST.map((item) => {
                const tick = ticks[item.symbol];
                const up =
                  tick && tick.prevQuote !== undefined && tick.quote >= tick.prevQuote;
                return (
                  <Link
                    key={item.symbol}
                    href={`/terminal?symbol=${encodeURIComponent(item.symbol)}`}
                    className="flex items-center justify-between py-2.5 hover:bg-[var(--bg-hover)] -mx-2 px-2 rounded transition-colors"
                  >
                    <div>
                      <div className="text-xs font-semibold">{item.name}</div>
                      <div className="text-[10px] text-[var(--text-muted)]">
                        {item.symbol} · {item.market}
                      </div>
                    </div>
                    <div className="text-right">
                      <div
                        className={`text-xs font-mono-num font-semibold flex items-center justify-end gap-1 ${
                          !tick
                            ? "text-[var(--text-muted)]"
                            : up
                            ? "text-emerald-400"
                            : "text-red-400"
                        }`}
                      >
                        {tick ? (
                          <>
                            {up ? (
                              <ArrowUpRight className="w-3 h-3" />
                            ) : (
                              <ArrowDownRight className="w-3 h-3" />
                            )}
                            {tick.quote.toFixed(tick.pip_size ?? 2)}
                          </>
                        ) : (
                          "Loading..."
                        )}
                      </div>
                      <div className="text-[10px] text-[var(--text-muted)] font-mono-num">
                        {tick
                          ? new Date(tick.epoch * 1000).toLocaleTimeString()
                          : "—"}
                      </div>
                    </div>
                  </Link>
                );
              })}
            </div>
          </div>
        </div>

        {/* Recent Trading Activity & Recent Transactions */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {/* Recent Settled Contracts */}
          <div className="surface-card p-5">
            <div className="flex items-center justify-between mb-3.5">
              <h2 className="text-sm font-semibold">Recent Trading Activity</h2>
              <Link href="/portfolio" className="text-xs text-sky-400 hover:underline">
                Full History →
              </Link>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-[11px] text-[var(--text-muted)] border-b border-[var(--border-subtle)]">
                    <th className="pb-2 font-medium">Contract</th>
                    <th className="pb-2 font-medium">Buy</th>
                    <th className="pb-2 font-medium">Sell</th>
                    <th className="pb-2 font-medium text-right">P&L</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {(portfolio?.profitTable || []).slice(0, 8).map((tx) => (
                    <tr key={tx.contract_id}>
                      <td className="py-2.5">
                        <div className="font-medium flex items-center gap-1.5">
                          <span>{tx.underlying_symbol || tx.contract_type}</span>
                          {tx.isAutomated && (
                            <span className="px-1 py-0.5 rounded bg-sky-500/15 text-sky-400 text-[9px] font-semibold">
                              AUTO
                            </span>
                          )}
                        </div>
                        <div className="text-[10px] text-[var(--text-muted)] font-mono-num">
                          #{tx.contract_id} · {tx.contract_type}
                        </div>
                      </td>
                      <td className="py-2.5 font-mono-num">{tx.buy_price.toFixed(2)}</td>
                      <td className="py-2.5 font-mono-num">{tx.sell_price.toFixed(2)}</td>
                      <td
                        className={`py-2.5 text-right font-mono-num font-semibold ${
                          tx.profit >= 0 ? "text-emerald-400" : "text-red-400"
                        }`}
                      >
                        {tx.profit >= 0 ? "+" : ""}
                        {tx.profit.toFixed(2)}
                      </td>
                    </tr>
                  ))}
                  {(!portfolio || portfolio.profitTable.length === 0) && (
                    <tr>
                      <td colSpan={4} className="py-6 text-center text-[var(--text-muted)]">
                        No settled contracts on this account yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Recent Account Transactions (Statement) */}
          <div className="surface-card p-5">
            <div className="flex items-center justify-between mb-3.5">
              <h2 className="text-sm font-semibold">Recent Statement Transactions</h2>
              <Link href="/portfolio" className="text-xs text-sky-400 hover:underline">
                All Transactions →
              </Link>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-[11px] text-[var(--text-muted)] border-b border-[var(--border-subtle)]">
                    <th className="pb-2 font-medium">Action</th>
                    <th className="pb-2 font-medium">Time</th>
                    <th className="pb-2 font-medium text-right">Amount</th>
                    <th className="pb-2 font-medium text-right">Balance</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {(portfolio?.statement || []).slice(0, 8).map((tx) => (
                    <tr key={tx.transaction_id}>
                      <td className="py-2.5 capitalize font-medium">
                        {tx.action_type}
                        <div className="text-[10px] text-[var(--text-muted)] font-mono-num">
                          Ref #{tx.transaction_id}
                        </div>
                      </td>
                      <td className="py-2.5 text-[var(--text-secondary)] font-mono-num">
                        {new Date(tx.transaction_time * 1000).toLocaleString()}
                      </td>
                      <td
                        className={`py-2.5 text-right font-mono-num font-semibold ${
                          tx.amount >= 0 ? "text-emerald-400" : "text-red-400"
                        }`}
                      >
                        {tx.amount >= 0 ? "+" : ""}
                        {tx.amount.toFixed(2)}
                      </td>
                      <td className="py-2.5 text-right font-mono-num">
                        {tx.balance_after.toFixed(2)}
                      </td>
                    </tr>
                  ))}
                  {(!portfolio || portfolio.statement.length === 0) && (
                    <tr>
                      <td colSpan={4} className="py-6 text-center text-[var(--text-muted)]">
                        No statement transactions retrieved yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </AppShell>
  );
}
