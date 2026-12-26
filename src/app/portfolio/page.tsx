"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Download, RefreshCw } from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { useApp } from "@/components/providers/AppProvider";
import type { DerivOpenContract } from "@/lib/deriv/types";

interface PortfolioData {
  connected: boolean;
  account: {
    derivAccountId: string;
    accountType: "DEMO" | "REAL";
    currency: string;
    balance: number;
  } | null;
  openPositions: DerivOpenContract[];
  profitTable: {
    contract_id: number;
    transaction_id: number;
    contract_type: string;
    underlying_symbol?: string;
    longcode?: string;
    buy_price: number;
    sell_price: number;
    payout: number;
    profit: number;
    purchase_time: number;
    sell_time: number;
    isAutomated?: boolean;
  }[];
  statement: {
    transaction_id: number;
    contract_id?: number;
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
  };
}

export default function PortfolioPage() {
  const { activeAccount, pushToast, refreshSession } = useApp();
  const [data, setData] = useState<PortfolioData | null>(null);
  const [tab, setTab] = useState<"open" | "profit" | "statement">("open");
  const [sourceFilter, setSourceFilter] = useState<"ALL" | "MANUAL" | "AUTO">("ALL");
  const [loading, setLoading] = useState(true);
  const [sellingId, setSellingId] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = activeAccount
        ? `?derivAccountId=${encodeURIComponent(activeAccount.derivAccountId)}&limit=100`
        : "";
      const res = await fetch(`/api/deriv/portfolio${qs}`, { cache: "no-store" });
      if (res.ok) setData(await res.json());
    } finally {
      setLoading(false);
    }
  }, [activeAccount]);

  useEffect(() => {
    load();
  }, [load]);

  const handleSell = async (contractId: number) => {
    if (!activeAccount) return;
    setSellingId(contractId);
    try {
      const res = await fetch("/api/deriv/sell", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          derivAccountId: activeAccount.derivAccountId,
          contractId,
          price: 0,
        }),
      });
      const out = await res.json();
      if (!res.ok) {
        pushToast({ title: "Sell Error", message: out.error || "Sell failed", severity: "ERROR" });
      } else {
        pushToast({
          title: `Contract #${contractId} Sold`,
          message: `Proceeds: ${out.sell.sold_for} ${activeAccount.currency}`,
          severity: "SUCCESS",
        });
        await refreshSession();
        await load();
      }
    } finally {
      setSellingId(null);
    }
  };

  const exportCsv = () => {
    if (!data) return;
    const rows =
      tab === "statement"
        ? [
            ["Transaction ID", "Action", "Amount", "Balance After", "Time", "Description"],
            ...data.statement.map((s) => [
              s.transaction_id,
              s.action_type,
              s.amount,
              s.balance_after,
              new Date(s.transaction_time * 1000).toISOString(),
              (s.longcode || "").replace(/,/g, ";"),
            ]),
          ]
        : [
            ["Contract ID", "Symbol", "Type", "Source", "Buy Price", "Sell Price", "Profit", "Purchase Time", "Sell Time"],
            ...data.profitTable.map((p) => [
              p.contract_id,
              p.underlying_symbol || "",
              p.contract_type,
              p.isAutomated ? "AUTOMATED" : "MANUAL",
              p.buy_price,
              p.sell_price,
              p.profit,
              new Date(p.purchase_time * 1000).toISOString(),
              new Date(p.sell_time * 1000).toISOString(),
            ]),
          ];
    const csv = rows.map((r) => r.join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `framaks-${activeAccount?.derivAccountId || "account"}-${tab}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const filteredProfit = (data?.profitTable || []).filter((tx) => {
    if (sourceFilter === "AUTO") return Boolean(tx.isAutomated);
    if (sourceFilter === "MANUAL") return !tx.isAutomated;
    return true;
  });

  const currency = activeAccount?.currency || data?.account?.currency || "USD";

  return (
    <AppShell>
      <div className="space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold tracking-tight">Portfolio &amp; Trading History</h1>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              Strictly isolated to active account:{" "}
              {activeAccount
                ? `${activeAccount.accountType} ${activeAccount.derivAccountId} (${activeAccount.currency})`
                : "No account connected"}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={exportCsv}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-xs font-medium"
            >
              <Download className="w-3.5 h-3.5" /> Export CSV
            </button>
            <button
              onClick={load}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} /> Sync
            </button>
          </div>
        </div>

        {/* Summary Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
          {[
            { label: "Total Realized P&L", value: data?.performance.totalPnl ?? 0, signed: true },
            { label: "24h P&L", value: data?.performance.dailyPnl ?? 0, signed: true },
            { label: "7d P&L", value: data?.performance.weeklyPnl ?? 0, signed: true },
            { label: "30d P&L", value: data?.performance.monthlyPnl ?? 0, signed: true },
          ].map((stat) => (
            <div key={stat.label} className="surface-card p-3.5">
              <div className="text-[11px] text-[var(--text-muted)]">{stat.label}</div>
              <div
                className={`mt-1 text-base font-bold font-mono-num ${
                  stat.value >= 0 ? "text-emerald-400" : "text-red-400"
                }`}
              >
                {stat.value >= 0 ? "+" : ""}
                {stat.value.toFixed(2)} {currency}
              </div>
            </div>
          ))}
          <div className="surface-card p-3.5">
            <div className="text-[11px] text-[var(--text-muted)]">Win Rate / Trades</div>
            <div className="mt-1 text-base font-bold font-mono-num">
              {data?.performance.winRate ?? 0}%{" "}
              <span className="text-xs font-normal text-[var(--text-muted)]">
                ({data?.performance.wonTrades ?? 0}W / {data?.performance.lostTrades ?? 0}L)
              </span>
            </div>
          </div>
        </div>

        {/* Tabs */}
        <div className="surface-card overflow-hidden">
          <div className="px-4 py-2.5 border-b border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              {[
                { id: "open", label: `Open Positions (${data?.openPositions.length || 0})` },
                { id: "profit", label: `Profit Table (${data?.profitTable.length || 0})` },
                { id: "statement", label: `Statement (${data?.statement.length || 0})` },
              ].map((t) => (
                <button
                  key={t.id}
                  onClick={() => setTab(t.id as "open" | "profit" | "statement")}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium ${
                    tab === t.id
                      ? "bg-sky-500/15 text-sky-400"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {tab === "profit" && (
              <div className="flex items-center gap-1 text-xs">
                {(["ALL", "MANUAL", "AUTO"] as const).map((f) => (
                  <button
                    key={f}
                    onClick={() => setSourceFilter(f)}
                    className={`px-2 py-1 rounded text-[11px] ${
                      sourceFilter === f
                        ? "bg-[var(--bg-hover)] font-semibold"
                        : "text-[var(--text-muted)]"
                    }`}
                  >
                    {f}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="p-4 overflow-x-auto">
            {tab === "open" && (
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-[11px] text-[var(--text-muted)] border-b border-[var(--border-subtle)]">
                    <th className="pb-2">Contract</th>
                    <th className="pb-2">Symbol</th>
                    <th className="pb-2">Buy Price</th>
                    <th className="pb-2">Bid / Current</th>
                    <th className="pb-2">Unrealized P&L</th>
                    <th className="pb-2 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {(data?.openPositions || []).map((p) => {
                    const pnl = Number(p.profit ?? 0);
                    return (
                      <tr key={p.contract_id}>
                        <td className="py-2.5 font-mono-num">
                          #{p.contract_id} · {p.contract_type}
                        </td>
                        <td className="py-2.5 font-medium">
                          {p.underlying_symbol || p.underlying || "—"}
                        </td>
                        <td className="py-2.5 font-mono-num">
                          {Number(p.buy_price || 0).toFixed(2)} {currency}
                        </td>
                        <td className="py-2.5 font-mono-num">
                          {p.bid_price !== undefined ? Number(p.bid_price).toFixed(2) : "—"}
                        </td>
                        <td
                          className={`py-2.5 font-mono-num font-semibold ${
                            pnl >= 0 ? "text-emerald-400" : "text-red-400"
                          }`}
                        >
                          {pnl >= 0 ? "+" : ""}
                          {pnl.toFixed(2)}
                        </td>
                        <td className="py-2.5 text-right">
                          {p.is_valid_to_sell === 1 ? (
                            <button
                              onClick={() => handleSell(p.contract_id)}
                              disabled={sellingId === p.contract_id}
                              className="px-2.5 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-400 font-semibold"
                            >
                              {sellingId === p.contract_id ? "Selling..." : "Sell"}
                            </button>
                          ) : (
                            <span className="text-[var(--text-muted)]">Hold to expiry</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {(!data || data.openPositions.length === 0) && (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-[var(--text-muted)]">
                        No open contracts on this account.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}

            {tab === "profit" && (
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-[11px] text-[var(--text-muted)] border-b border-[var(--border-subtle)]">
                    <th className="pb-2">Contract</th>
                    <th className="pb-2">Source</th>
                    <th className="pb-2">Buy</th>
                    <th className="pb-2">Sell / Payout</th>
                    <th className="pb-2">Profit</th>
                    <th className="pb-2 text-right">Settled At</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {filteredProfit.map((tx) => (
                    <tr key={tx.contract_id}>
                      <td className="py-2.5">
                        <div className="font-semibold">
                          {tx.underlying_symbol || "Instrument"} · {tx.contract_type}
                        </div>
                        <div className="text-[10px] text-[var(--text-muted)] font-mono-num">
                          #{tx.contract_id}
                        </div>
                      </td>
                      <td className="py-2.5">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                            tx.isAutomated
                              ? "bg-sky-500/15 text-sky-400"
                              : "bg-[var(--bg-elevated)] text-[var(--text-secondary)]"
                          }`}
                        >
                          {tx.isAutomated ? "AUTOMATED" : "MANUAL"}
                        </span>
                      </td>
                      <td className="py-2.5 font-mono-num">{tx.buy_price.toFixed(2)}</td>
                      <td className="py-2.5 font-mono-num">{tx.sell_price.toFixed(2)}</td>
                      <td
                        className={`py-2.5 font-mono-num font-semibold ${
                          tx.profit >= 0 ? "text-emerald-400" : "text-red-400"
                        }`}
                      >
                        {tx.profit >= 0 ? "+" : ""}
                        {tx.profit.toFixed(2)} {currency}
                      </td>
                      <td className="py-2.5 text-right font-mono-num text-[var(--text-secondary)]">
                        {new Date((tx.sell_time || tx.purchase_time) * 1000).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                  {filteredProfit.length === 0 && (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-[var(--text-muted)]">
                        No settled trades matching filter.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}

            {tab === "statement" && (
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-[11px] text-[var(--text-muted)] border-b border-[var(--border-subtle)]">
                    <th className="pb-2">Ref ID</th>
                    <th className="pb-2">Action</th>
                    <th className="pb-2">Description</th>
                    <th className="pb-2 text-right">Amount</th>
                    <th className="pb-2 text-right">Balance After</th>
                    <th className="pb-2 text-right">Timestamp</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {(data?.statement || []).map((tx) => (
                    <tr key={tx.transaction_id}>
                      <td className="py-2.5 font-mono-num">#{tx.transaction_id}</td>
                      <td className="py-2.5 capitalize font-semibold">{tx.action_type}</td>
                      <td className="py-2.5 max-w-md truncate text-[var(--text-secondary)]">
                        {tx.longcode || "—"}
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
                        {tx.balance_after.toFixed(2)} {currency}
                      </td>
                      <td className="py-2.5 text-right font-mono-num text-[var(--text-secondary)]">
                        {new Date(tx.transaction_time * 1000).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                  {(!data || data.statement.length === 0) && (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-[var(--text-muted)]">
                        No statement records available.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>
    </AppShell>
  );
}
