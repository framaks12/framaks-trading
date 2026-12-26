"use client";

import React, { useEffect } from "react";
import Link from "next/link";
import {
  Activity,
  ArrowRight,
  BarChart3,
  Bot,
  Lock,
  ShieldCheck,
  Sliders,
  Zap,
} from "lucide-react";
import { useApp } from "@/components/providers/AppProvider";

const FEATURED_SYMBOLS = [
  { symbol: "1HZ100V", label: "Volatility 100 (1s)" },
  { symbol: "1HZ50V", label: "Volatility 50 (1s)" },
  { symbol: "R_100", label: "Volatility 100" },
  { symbol: "R_75", label: "Volatility 75" },
  { symbol: "cryBTCUSD", label: "BTC / USD" },
  { symbol: "frxEURUSD", label: "EUR / USD" },
];

export default function LandingPage() {
  const { authenticated, ticks, subscribeSymbol, unsubscribeSymbol, wsConnected } =
    useApp();

  useEffect(() => {
    for (const s of FEATURED_SYMBOLS) subscribeSymbol(s.symbol);
    return () => {
      for (const s of FEATURED_SYMBOLS) unsubscribeSymbol(s.symbol);
    };
  }, [subscribeSymbol, unsubscribeSymbol]);

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)] flex flex-col">
      {/* Header */}
      <header className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/90 backdrop-blur sticky top-0 z-20">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-sky-600 flex items-center justify-center font-bold text-white text-sm">
              FT
            </div>
            <div className="leading-tight">
              <div className="font-semibold text-sm tracking-tight">
                Framaks Trading
              </div>
              <div className="text-[11px] text-[var(--text-muted)]">
                trading.framaks.online
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            {authenticated ? (
              <Link
                href="/terminal"
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-sm font-medium transition-colors"
              >
                Open Terminal
                <ArrowRight className="w-4 h-4" />
              </Link>
            ) : (
              <>
                <Link
                  href="/login"
                  className="px-4 py-2 rounded-lg text-sm font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
                >
                  Sign In
                </Link>
                <Link
                  href="/register"
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-sm font-medium transition-colors"
                >
                  Get Started
                  <ArrowRight className="w-4 h-4" />
                </Link>
              </>
            )}
          </div>
        </div>
      </header>

      {/* Live Official Deriv Market Strip */}
      <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-x-auto">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-2.5 flex items-center gap-6 min-w-max">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-muted)] uppercase tracking-wider shrink-0">
            <Activity
              className={`w-3.5 h-3.5 ${wsConnected ? "text-emerald-400" : "text-amber-400"}`}
            />
            Live Deriv Feed
          </div>
          {FEATURED_SYMBOLS.map((item) => {
            const tick = ticks[item.symbol];
            const up = tick && tick.prevQuote !== undefined && tick.quote >= tick.prevQuote;
            return (
              <div
                key={item.symbol}
                className="flex items-center gap-2 text-xs shrink-0"
              >
                <span className="text-[var(--text-secondary)] font-medium">
                  {item.label}
                </span>
                <span
                  className={`font-mono-num font-semibold ${
                    !tick
                      ? "text-[var(--text-muted)]"
                      : up
                      ? "text-emerald-400"
                      : "text-red-400"
                  }`}
                >
                  {tick ? tick.quote.toFixed(tick.pip_size ?? 2) : "—"}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Hero Section */}
      <main className="flex-1">
        <section className="max-w-7xl mx-auto px-4 sm:px-6 py-16 lg:py-24">
          <div className="max-w-3xl">
            <p className="text-xs font-semibold uppercase tracking-widest text-sky-400 mb-4">
              Independent Third-Party Deriv API Trading Platform
            </p>
            <h1 className="text-3xl sm:text-5xl font-bold tracking-tight leading-[1.12]">
              Institutional execution, live charting, and disciplined risk controls for Deriv traders.
            </h1>
            <p className="mt-5 text-base sm:text-lg text-[var(--text-secondary)] leading-relaxed max-w-2xl">
              Connect your authorized Deriv Demo or Real account via OAuth 2.0 PKCE or scoped Personal Access Token. Analyze real-time Deriv WebSocket feeds, execute verified proposals, monitor open contracts, and run strictly guarded automated strategies from one unified workspace.
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-3">
              <Link
                href={authenticated ? "/terminal" : "/register"}
                className="inline-flex items-center gap-2 px-5 py-3 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-sm font-semibold transition-colors"
              >
                {authenticated ? "Launch Trading Terminal" : "Create Trading Account"}
                <ArrowRight className="w-4 h-4" />
              </Link>
              <Link
                href="/login"
                className="inline-flex items-center gap-2 px-5 py-3 rounded-lg bg-[var(--bg-surface)] hover:bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-sm font-medium transition-colors"
              >
                Sign In to Dashboard
              </Link>
            </div>
          </div>

          {/* Core Capabilities */}
          <div className="mt-16 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {[
              {
                icon: Zap,
                title: "Official Deriv v1 REST & WebSocket",
                desc: "Direct OTP-authenticated WebSocket execution, live tick streams, verified price proposals, real-time open contract tracking, and instant early sell.",
              },
              {
                icon: BarChart3,
                title: "Advanced Technical Charting",
                desc: "TradingView Lightweight Charts with Candlestick, Line, Area, and Tick modes plus SMA, EMA, Bollinger Bands, RSI, MACD, drawings, and live price alerts.",
              },
              {
                icon: ShieldCheck,
                title: "Strict Demo & Real Isolation",
                desc: "Demo and Real accounts are segregated end-to-end across balances, contracts, statements, and strategies with mandatory real-money confirmations.",
              },
              {
                icon: Bot,
                title: "Guarded Automated Strategies",
                desc: "Build indicator-driven strategies with explicit user authorization, max daily loss limits, trade caps, UTC schedules, and an instant STOP ALL kill switch.",
              },
              {
                icon: Lock,
                title: "Encrypted Server-Side Credentials",
                desc: "Your Deriv tokens are encrypted at rest with AES-256-GCM and never exposed to frontend storage, logs, or administrator accounts.",
              },
              {
                icon: Sliders,
                title: "Complete Portfolio & Analytics",
                desc: "Real-time balance sync, open position monitoring, verified daily/weekly/monthly P&L analytics, profit tables, and exportable transaction statements.",
              },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <div key={item.title} className="surface-card p-5">
                  <div className="w-9 h-9 rounded-lg bg-sky-500/10 border border-sky-500/20 flex items-center justify-center mb-3.5">
                    <Icon className="w-4 h-4 text-sky-400" />
                  </div>
                  <h2 className="text-sm font-semibold">{item.title}</h2>
                  <p className="mt-1.5 text-xs text-[var(--text-secondary)] leading-relaxed">
                    {item.desc}
                  </p>
                </div>
              );
            })}
          </div>
        </section>
      </main>

      {/* Compliance & Independence Notice */}
      <footer className="border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] py-6 px-4 sm:px-6">
        <div className="max-w-7xl mx-auto text-xs text-[var(--text-muted)] space-y-2 leading-relaxed">
          <p>
            <strong className="text-[var(--text-secondary)]">
              Independent Third-Party Notice:
            </strong>{" "}
            Framaks Trading (trading.framaks.online) is an independent third-party
            financial technology platform integrated with Deriv&apos;s officially supported
            APIs. Framaks Trading is not owned, operated, or endorsed by Deriv.
          </p>
          <p>
            <strong className="text-[var(--text-secondary)]">Risk Disclosure:</strong>{" "}
            Trading options, multipliers, forex, synthetic indices, and derivatives involves
            significant risk and can result in the loss of all invested funds. Never trade
            with money you cannot afford to lose. Automated trading tools do not guarantee
            profits.
          </p>
        </div>
      </footer>
    </div>
  );
}
