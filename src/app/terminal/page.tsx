"use client";

import React, { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  RefreshCw,
  Search,
  ShieldAlert,
  X,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { TradingChart } from "@/components/charts/TradingChart";
import { useApp } from "@/components/providers/AppProvider";
import type {
  DerivActiveSymbol,
  DerivContractForItem,
  DerivOpenContract,
} from "@/lib/deriv/types";

interface MarketCategory {
  key: string;
  label: string;
  count: number;
  symbols: DerivActiveSymbol[];
}

interface ProposalData {
  id: string;
  ask_price: number;
  payout: number;
  spot: number;
  spot_time: number;
  date_expiry?: number;
  longcode: string;
  currency: string;
  potentialProfit: number | null;
  returnPct: number | null;
}

const CONTRACT_DISPLAY_LABELS: Record<string, { label: string; tone: "bull" | "bear" | "neutral" }> = {
  CALL: { label: "Rise (CALL)", tone: "bull" },
  PUT: { label: "Fall (PUT)", tone: "bear" },
  CALLE: { label: "Rise / Equals", tone: "bull" },
  PUTE: { label: "Fall / Equals", tone: "bear" },
  MULTUP: { label: "Multiplier Up", tone: "bull" },
  MULTDOWN: { label: "Multiplier Down", tone: "bear" },
  DIGITOVER: { label: "Digit Over", tone: "bull" },
  DIGITUNDER: { label: "Digit Under", tone: "bear" },
  DIGITEVEN: { label: "Digit Even", tone: "bull" },
  DIGITODD: { label: "Digit Odd", tone: "bear" },
  DIGITMATCH: { label: "Digit Matches", tone: "bull" },
  DIGITDIFF: { label: "Digit Differs", tone: "bear" },
  ONETOUCH: { label: "Touch", tone: "bull" },
  NOTOUCH: { label: "No Touch", tone: "bear" },
  HIGHER: { label: "Higher", tone: "bull" },
  LOWER: { label: "Lower", tone: "bear" },
  ASIANU: { label: "Asian Up", tone: "bull" },
  ASIAND: { label: "Asian Down", tone: "bear" },
  ACCU: { label: "Accumulator", tone: "neutral" },
};

function TerminalInner() {
  const searchParams = useSearchParams();
  const initialSymbol = searchParams.get("symbol") || "1HZ100V";
  const {
    activeAccount,
    ticks,
    liveOpenContracts,
    subscribeSymbol,
    unsubscribeSymbol,
    pushToast,
    refreshSession,
  } = useApp();

  const [categories, setCategories] = useState<MarketCategory[]>([]);
  const [selectedCategory, setSelectedCategory] = useState<string>("all");
  const [search, setSearch] = useState("");
  const [selectedSymbol, setSelectedSymbol] = useState<string>(initialSymbol);

  const [contractsFor, setContractsFor] = useState<DerivContractForItem[]>([]);
  const [contractType, setContractType] = useState<string>("CALL");
  const [stake, setStake] = useState<string>("1");
  const [duration, setDuration] = useState<string>("5");
  const [durationUnit, setDurationUnit] = useState<"t" | "s" | "m" | "h" | "d">("t");
  const [barrier, setBarrier] = useState<string>("");
  const [multiplier, setMultiplier] = useState<number>(10);
  const [stopLoss, setStopLoss] = useState<string>("");
  const [takeProfit, setTakeProfit] = useState<string>("");

  const [proposal, setProposal] = useState<ProposalData | null>(null);
  const [proposalLoading, setProposalLoading] = useState(false);
  const [proposalError, setProposalError] = useState<string | null>(null);

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [realAck, setRealAck] = useState(false);
  const [executing, setExecuting] = useState(false);

  const [openPositions, setOpenPositions] = useState<DerivOpenContract[]>([]);
  const [sellingId, setSellingId] = useState<number | null>(null);

  // Load official active_symbols from Deriv
  useEffect(() => {
    fetch("/api/deriv/markets")
      .then((r) => r.json())
      .then((data) => {
        if (Array.isArray(data.categories)) {
          setCategories(data.categories);
        }
      })
      .catch(() => {});
  }, []);

  // Subscribe live tick for selected symbol
  useEffect(() => {
    subscribeSymbol(selectedSymbol);
    return () => unsubscribeSymbol(selectedSymbol);
  }, [selectedSymbol, subscribeSymbol, unsubscribeSymbol]);

  // Fetch officially available contract types for selected symbol
  useEffect(() => {
    let active = true;
    setProposal(null);
    setProposalError(null);
    fetch(`/api/deriv/contracts-for?symbol=${encodeURIComponent(selectedSymbol)}`)
      .then((r) => r.json())
      .then((data) => {
        if (!active) return;
        const avail: DerivContractForItem[] = data.available || [];
        setContractsFor(avail);
        const types = [...new Set(avail.map((c) => c.contract_type))];
        if (types.length > 0 && !types.includes(contractType)) {
          if (types.includes("CALL")) setContractType("CALL");
          else setContractType(types[0]);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [selectedSymbol]); // eslint-disable-line react-hooks/exhaustive-deps

  // Load initial open positions for active account
  const loadOpenPositions = useCallback(async () => {
    if (!activeAccount) {
      setOpenPositions([]);
      return;
    }
    const res = await fetch(
      `/api/deriv/portfolio?derivAccountId=${encodeURIComponent(activeAccount.derivAccountId)}&limit=10`,
      { cache: "no-store" }
    );
    if (res.ok) {
      const data = await res.json();
      setOpenPositions(data.openPositions || []);
    }
  }, [activeAccount]);

  useEffect(() => {
    loadOpenPositions();
  }, [loadOpenPositions]);

  // Merge live WebSocket open contract updates with initial portfolio
  const mergedPositions = useMemo(() => {
    const map = new Map<number, DerivOpenContract>();
    for (const p of openPositions) {
      if (p.contract_id) map.set(Number(p.contract_id), p);
    }
    for (const live of Object.values(liveOpenContracts)) {
      if (live.contract_id) map.set(Number(live.contract_id), live);
    }
    return Array.from(map.values()).sort(
      (a, b) => (b.purchase_time || 0) - (a.purchase_time || 0)
    );
  }, [openPositions, liveOpenContracts]);

  const allSymbols = useMemo(
    () => categories.flatMap((c) => c.symbols),
    [categories]
  );

  const activeSymbolMeta = useMemo(
    () =>
      allSymbols.find((s) => s.underlying_symbol === selectedSymbol) || {
        underlying_symbol: selectedSymbol,
        underlying_symbol_name: selectedSymbol,
        market: "synthetic_index",
        pip_size: 0.01,
        exchange_is_open: 1,
        is_trading_suspended: 0,
      },
    [allSymbols, selectedSymbol]
  );

  const pipPrecision = useMemo(() => {
    const ps = activeSymbolMeta.pip_size || 0.01;
    if (ps >= 1) return 0;
    return Math.max(2, Math.round(-Math.log10(ps)));
  }, [activeSymbolMeta]);

  const filteredSymbols = useMemo(() => {
    const base =
      selectedCategory === "all"
        ? allSymbols
        : categories.find((c) => c.key === selectedCategory)?.symbols || [];
    if (!search.trim()) return base.slice(0, 60);
    const q = search.toLowerCase();
    return base.filter(
      (s) =>
        s.underlying_symbol.toLowerCase().includes(q) ||
        s.underlying_symbol_name.toLowerCase().includes(q)
    );
  }, [allSymbols, categories, selectedCategory, search]);

  const availableTypes = useMemo(() => {
    const seen = new Set<string>();
    const list: DerivContractForItem[] = [];
    for (const item of contractsFor) {
      if (!seen.has(item.contract_type)) {
        seen.add(item.contract_type);
        list.push(item);
      }
    }
    return list;
  }, [contractsFor]);

  const selectedContractMeta = availableTypes.find(
    (c) => c.contract_type === contractType
  );
  const isMultiplier = contractType === "MULTUP" || contractType === "MULTDOWN";
  const isAccumulator = contractType === "ACCU";
  const needsDigitBarrier = [
    "DIGITOVER",
    "DIGITUNDER",
    "DIGITMATCH",
    "DIGITDIFF",
  ].includes(contractType);
  const needsPriceBarrier = ["HIGHER", "LOWER", "ONETOUCH", "NOTOUCH"].includes(
    contractType
  );

  const liveTick = ticks[selectedSymbol];
  const tickUp =
    liveTick && liveTick.prevQuote !== undefined && liveTick.quote >= liveTick.prevQuote;

  const requestProposal = useCallback(async () => {
    setProposalLoading(true);
    setProposalError(null);
    try {
      const stakeNum = Number(stake);
      if (!stakeNum || stakeNum <= 0) {
        setProposalError("Enter a valid positive stake amount.");
        return;
      }
      const payload: Record<string, unknown> = {
        symbol: selectedSymbol,
        contractType,
        amount: stakeNum,
        basis: "stake",
        currency: activeAccount?.currency || "USD",
        derivAccountId: activeAccount?.derivAccountId,
      };
      if (isMultiplier) {
        payload.multiplier = multiplier;
        if (Number(stopLoss) > 0) payload.stopLoss = Number(stopLoss);
        if (Number(takeProfit) > 0) payload.takeProfit = Number(takeProfit);
      } else if (isAccumulator) {
        payload.growthRate = 0.01;
      } else {
        payload.duration = Math.max(1, Number(duration) || 5);
        payload.durationUnit = durationUnit;
      }
      if (needsDigitBarrier) {
        payload.barrier = barrier !== "" ? barrier : "5";
      } else if (needsPriceBarrier && barrier.trim()) {
        payload.barrier = barrier.trim();
      } else if (needsPriceBarrier && selectedContractMeta?.barrier) {
        payload.barrier = selectedContractMeta.barrier;
      }

      const res = await fetch("/api/deriv/proposal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setProposal(null);
        setProposalError(data.error || "Unable to quote proposal");
      } else {
        setProposal(data.proposal);
      }
    } catch {
      setProposalError("Network error requesting Deriv proposal");
    } finally {
      setProposalLoading(false);
    }
  }, [
    stake,
    selectedSymbol,
    contractType,
    activeAccount,
    isMultiplier,
    isAccumulator,
    multiplier,
    stopLoss,
    takeProfit,
    duration,
    durationUnit,
    needsDigitBarrier,
    needsPriceBarrier,
    barrier,
    selectedContractMeta,
  ]);

  const executeTrade = async () => {
    if (!activeAccount || !proposal) return;
    setExecuting(true);
    try {
      const res = await fetch("/api/deriv/trade", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          derivAccountId: activeAccount.derivAccountId,
          accountType: activeAccount.accountType,
          proposalId: proposal.id,
          maxPrice: Number((proposal.ask_price * 1.02).toFixed(2)),
          symbol: selectedSymbol,
          symbolName: activeSymbolMeta.underlying_symbol_name,
          contractType,
          duration: isMultiplier || isAccumulator ? undefined : Number(duration),
          durationUnit: isMultiplier || isAccumulator ? undefined : durationUnit,
          basis: "stake",
          stake: Number(stake),
          confirmed: true,
          realMoneyAcknowledged:
            activeAccount.accountType === "REAL" ? realAck : true,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        pushToast({
          title: "Trade Execution Failed",
          message: data.error || "Deriv rejected the trade",
          severity: "ERROR",
        });
      } else {
        setConfirmOpen(false);
        setRealAck(false);
        setProposal(null);
        pushToast({
          title: `Contract #${data.contract.contract_id} Purchased`,
          message: `Bought ${contractType} on ${selectedSymbol} for ${data.contract.buy_price} ${data.currency}`,
          severity: "SUCCESS",
        });
        await refreshSession();
        await loadOpenPositions();
      }
    } catch {
      pushToast({
        title: "Trade Error",
        message: "Network error submitting trade",
        severity: "ERROR",
      });
    } finally {
      setExecuting(false);
    }
  };

  const handleSellEarly = async (contractId: number) => {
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
      const data = await res.json();
      if (!res.ok) {
        pushToast({
          title: "Sell Failed",
          message: data.error || "Contract cannot be sold early",
          severity: "ERROR",
        });
      } else {
        pushToast({
          title: `Contract #${contractId} Sold`,
          message: `Sold for ${data.sell.sold_for} ${activeAccount.currency}`,
          severity: "SUCCESS",
        });
        await refreshSession();
        await loadOpenPositions();
      }
    } finally {
      setSellingId(null);
    }
  };

  return (
    <AppShell>
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        {/* LEFT PANE: Market Instruments Selector */}
        <aside className="xl:col-span-3 surface-card flex flex-col max-h-[620px] xl:max-h-[780px]">
          <div className="p-3 border-b border-[var(--border-subtle)] space-y-2">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                Deriv Markets ({allSymbols.length})
              </h2>
            </div>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 top-2.5" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search Forex, Synthetics, Crypto..."
                className="input-field w-full pl-8 py-1.5 text-xs"
              />
            </div>
            <div className="flex items-center gap-1 overflow-x-auto pb-1">
              <button
                onClick={() => setSelectedCategory("all")}
                className={`px-2 py-1 rounded text-[11px] shrink-0 ${
                  selectedCategory === "all"
                    ? "bg-sky-500/20 text-sky-400 font-semibold"
                    : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                All
              </button>
              {categories.map((cat) => (
                <button
                  key={cat.key}
                  onClick={() => setSelectedCategory(cat.key)}
                  className={`px-2 py-1 rounded text-[11px] shrink-0 ${
                    selectedCategory === cat.key
                      ? "bg-sky-500/20 text-sky-400 font-semibold"
                      : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  {cat.label.split(" ")[0]} ({cat.count})
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-[var(--border-subtle)]">
            {filteredSymbols.map((sym) => {
              const active = sym.underlying_symbol === selectedSymbol;
              const open = sym.exchange_is_open === 1 && sym.is_trading_suspended === 0;
              const t = ticks[sym.underlying_symbol];
              return (
                <button
                  key={sym.underlying_symbol}
                  onClick={() => setSelectedSymbol(sym.underlying_symbol)}
                  className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 text-xs transition-colors ${
                    active ? "bg-sky-500/12 border-l-2 border-l-sky-500" : "hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <div className="min-w-0">
                    <div className="font-medium truncate">
                      {sym.underlying_symbol_name}
                    </div>
                    <div className="text-[10px] text-[var(--text-muted)] font-mono-num flex items-center gap-1.5">
                      <span>{sym.underlying_symbol}</span>
                      <span
                        className={open ? "text-emerald-400" : "text-red-400"}
                      >
                        {open ? "Open" : "Closed"}
                      </span>
                    </div>
                  </div>
                  {t && (
                    <span className="font-mono-num font-semibold text-xs shrink-0">
                      {t.quote.toFixed(t.pip_size ?? 2)}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </aside>

        {/* CENTER PANE: Live Header + Advanced Chart + Open Contracts */}
        <section className="xl:col-span-6 space-y-4">
          {/* Selected Instrument Live Banner */}
          <div className="surface-card px-4 py-3 flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base font-bold tracking-tight">
                  {activeSymbolMeta.underlying_symbol_name}
                </h1>
                <span className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] font-mono-num text-[11px] text-[var(--text-secondary)]">
                  {selectedSymbol}
                </span>
              </div>
              <p className="text-[11px] text-[var(--text-muted)] capitalize">
                {activeSymbolMeta.market.replace(/_/g, " ")} ·{" "}
                {activeSymbolMeta.exchange_is_open === 1 ? "Market Open" : "Market Closed"}
              </p>
            </div>

            <div className="text-right">
              <div
                className={`text-2xl font-bold font-mono-num flex items-center justify-end gap-1.5 ${
                  !liveTick
                    ? "text-[var(--text-muted)]"
                    : tickUp
                    ? "text-emerald-400"
                    : "text-red-400"
                }`}
              >
                {liveTick ? (
                  <>
                    {tickUp ? <ArrowUp className="w-4 h-4" /> : <ArrowDown className="w-4 h-4" />}
                    {liveTick.quote.toFixed(liveTick.pip_size ?? pipPrecision)}
                  </>
                ) : (
                  "—"
                )}
              </div>
              <div className="text-[10px] text-[var(--text-muted)] font-mono-num">
                {liveTick
                  ? `Bid ${liveTick.bid?.toFixed(pipPrecision) ?? "—"} / Ask ${liveTick.ask?.toFixed(pipPrecision) ?? "—"}`
                  : "Connecting to Deriv tick stream..."}
              </div>
            </div>
          </div>

          {/* Interactive TradingView Lightweight Chart */}
          <TradingChart
            symbol={selectedSymbol}
            symbolName={activeSymbolMeta.underlying_symbol_name}
            pipSize={pipPrecision}
            liveTick={liveTick}
          />

          {/* Live Open Contracts & Recent Settlements Panel */}
          <div className="surface-card p-4">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                Open & Live Settling Contracts ({mergedPositions.length})
              </h2>
              <button
                onClick={loadOpenPositions}
                className="text-xs text-sky-400 hover:underline inline-flex items-center gap-1"
              >
                <RefreshCw className="w-3 h-3" /> Refresh
              </button>
            </div>

            {mergedPositions.length === 0 ? (
              <p className="text-xs text-[var(--text-muted)] py-4 text-center">
                No active open contracts on {activeAccount ? activeAccount.derivAccountId : "account"}.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left text-[11px] text-[var(--text-muted)] border-b border-[var(--border-subtle)]">
                      <th className="pb-2 font-medium">Contract</th>
                      <th className="pb-2 font-medium">Entry / Spot</th>
                      <th className="pb-2 font-medium">Buy</th>
                      <th className="pb-2 font-medium">P&L</th>
                      <th className="pb-2 font-medium text-right">Status / Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {mergedPositions.slice(0, 10).map((c) => {
                      const profit = Number(c.profit ?? 0);
                      const settled =
                        c.is_sold === 1 ||
                        c.is_expired === 1 ||
                        c.status === "won" ||
                        c.status === "lost";
                      return (
                        <tr key={c.contract_id}>
                          <td className="py-2.5">
                            <div className="font-semibold">
                              {c.underlying_symbol || c.underlying || c.display_name} ·{" "}
                              {c.contract_type}
                            </div>
                            <div className="text-[10px] text-[var(--text-muted)] font-mono-num">
                              #{c.contract_id}
                            </div>
                          </td>
                          <td className="py-2.5 font-mono-num text-[11px]">
                            {c.entry_spot ?? "—"} → {c.current_spot ?? c.exit_tick ?? "—"}
                          </td>
                          <td className="py-2.5 font-mono-num">
                            {Number(c.buy_price || 0).toFixed(2)} {c.currency}
                          </td>
                          <td
                            className={`py-2.5 font-mono-num font-semibold ${
                              profit >= 0 ? "text-emerald-400" : "text-red-400"
                            }`}
                          >
                            {profit >= 0 ? "+" : ""}
                            {profit.toFixed(2)}
                          </td>
                          <td className="py-2.5 text-right">
                            {settled ? (
                              <span
                                className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                                  profit >= 0
                                    ? "bg-emerald-500/20 text-emerald-400"
                                    : "bg-red-500/20 text-red-400"
                                }`}
                              >
                                {c.status || (profit >= 0 ? "WON" : "LOST")}
                              </span>
                            ) : c.is_valid_to_sell === 1 ? (
                              <button
                                onClick={() => handleSellEarly(c.contract_id)}
                                disabled={sellingId === c.contract_id}
                                className="px-2.5 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-400 text-[11px] font-semibold"
                              >
                                {sellingId === c.contract_id ? "Selling..." : "Sell Now"}
                              </button>
                            ) : (
                              <span className="px-2 py-0.5 rounded bg-sky-500/15 text-sky-400 text-[10px] font-semibold">
                                OPEN
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>

        {/* RIGHT PANE: Order Ticket & Verified Proposal Execution */}
        <aside className="xl:col-span-3 space-y-4">
          <div className="surface-card p-4 space-y-4">
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
              <div>
                <h2 className="text-sm font-semibold">Order Ticket</h2>
                <p className="text-[11px] text-[var(--text-muted)]">
                  {activeAccount
                    ? `${activeAccount.accountType} · ${activeAccount.derivAccountId}`
                    : "Read-only (Connect Deriv to trade)"}
                </p>
              </div>
              {activeAccount && (
                <span
                  className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                    activeAccount.accountType === "REAL"
                      ? "bg-amber-500 text-slate-950"
                      : "bg-emerald-500 text-slate-950"
                  }`}
                >
                  {activeAccount.accountType}
                </span>
              )}
            </div>

            {/* Official Contract Types from Deriv contracts_for */}
            <div>
              <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1.5">
                Contract Type (Verified Available)
              </label>
              <select
                id="terminal-contract-type"
                value={contractType}
                onChange={(e) => {
                  setContractType(e.target.value);
                  setProposal(null);
                }}
                className="input-field w-full text-xs"
              >
                {availableTypes.length === 0 ? (
                  <option value="CALL">Loading available contracts...</option>
                ) : (
                  availableTypes.map((c) => (
                    <option key={c.contract_type} value={c.contract_type}>
                      {CONTRACT_DISPLAY_LABELS[c.contract_type]?.label ||
                        `${c.contract_category} — ${c.contract_type}`}
                    </option>
                  ))
                )}
              </select>
            </div>

            {/* Quick Direction Pills for Rise/Fall & Multipliers */}
            {(availableTypes.some((c) => c.contract_type === "CALL") &&
              availableTypes.some((c) => c.contract_type === "PUT")) && (
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setContractType("CALL");
                    setProposal(null);
                  }}
                  className={`py-2 rounded-lg text-xs font-semibold border transition-colors ${
                    contractType === "CALL"
                      ? "bg-emerald-500/20 border-emerald-500 text-emerald-400"
                      : "bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)]"
                  }`}
                >
                  ↑ Rise (CALL)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setContractType("PUT");
                    setProposal(null);
                  }}
                  className={`py-2 rounded-lg text-xs font-semibold border transition-colors ${
                    contractType === "PUT"
                      ? "bg-red-500/20 border-red-500 text-red-400"
                      : "bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)]"
                  }`}
                >
                  ↓ Fall (PUT)
                </button>
              </div>
            )}

            {/* Stake Amount */}
            <div>
              <label htmlFor="terminal-stake" className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                Stake ({activeAccount?.currency || "USD"})
              </label>
              <input
                id="terminal-stake"
                type="number"
                step="0.01"
                min="0.35"
                value={stake}
                onChange={(e) => {
                  setStake(e.target.value);
                  setProposal(null);
                }}
                className="input-field w-full font-mono-num"
              />
            </div>

            {/* Duration OR Multiplier */}
            {isMultiplier ? (
              <div className="space-y-3">
                <div>
                  <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                    Multiplier
                  </label>
                  <select
                    value={multiplier}
                    onChange={(e) => {
                      setMultiplier(Number(e.target.value));
                      setProposal(null);
                    }}
                    className="input-field w-full font-mono-num text-xs"
                  >
                    {(selectedContractMeta?.multiplier_range || [10, 20, 40, 50, 100]).map(
                      (m) => (
                        <option key={m} value={m}>
                          x{m}
                        </option>
                      )
                    )}
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                      Stop Loss (Opt.)
                    </label>
                    <input
                      type="number"
                      step="0.5"
                      min="0"
                      value={stopLoss}
                      onChange={(e) => setStopLoss(e.target.value)}
                      placeholder="e.g. 5"
                      className="input-field w-full font-mono-num text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                      Take Profit (Opt.)
                    </label>
                    <input
                      type="number"
                      step="0.5"
                      min="0"
                      value={takeProfit}
                      onChange={(e) => setTakeProfit(e.target.value)}
                      placeholder="e.g. 10"
                      className="input-field w-full font-mono-num text-xs"
                    />
                  </div>
                </div>
              </div>
            ) : !isAccumulator ? (
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label htmlFor="terminal-duration" className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                    Duration
                  </label>
                  <input
                    id="terminal-duration"
                    type="number"
                    min="1"
                    value={duration}
                    onChange={(e) => {
                      setDuration(e.target.value);
                      setProposal(null);
                    }}
                    className="input-field w-full font-mono-num"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                    Unit
                  </label>
                  <select
                    value={durationUnit}
                    onChange={(e) => {
                      setDurationUnit(e.target.value as "t" | "s" | "m" | "h" | "d");
                      setProposal(null);
                    }}
                    className="input-field w-full text-xs"
                  >
                    <option value="t">Ticks</option>
                    <option value="s">Seconds</option>
                    <option value="m">Minutes</option>
                    <option value="h">Hours</option>
                    <option value="d">Days</option>
                  </select>
                </div>
              </div>
            ) : null}

            {/* Barrier / Digit Prediction when required */}
            {(needsDigitBarrier || needsPriceBarrier) && (
              <div>
                <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                  {needsDigitBarrier ? "Last Digit Prediction (0–9)" : "Barrier Offset / Price"}
                </label>
                <input
                  type="text"
                  value={barrier}
                  onChange={(e) => {
                    setBarrier(e.target.value);
                    setProposal(null);
                  }}
                  placeholder={
                    needsDigitBarrier
                      ? "5"
                      : selectedContractMeta?.barrier || "+0.10"
                  }
                  className="input-field w-full font-mono-num"
                />
              </div>
            )}

            {/* Step 1: Request Live Proposal */}
            <button
              id="get-proposal-btn"
              type="button"
              onClick={requestProposal}
              disabled={proposalLoading}
              className="w-full py-2.5 px-4 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-strong)] text-xs font-semibold transition-colors"
            >
              {proposalLoading ? "Fetching Official Deriv Quote..." : "Get Live Proposal"}
            </button>

            {proposalError && (
              <div role="alert" className="p-2.5 rounded-lg bg-red-500/10 border border-red-500/30 text-red-400 text-xs">
                {proposalError}
              </div>
            )}

            {/* Verified Deriv Proposal Summary */}
            {proposal && (
              <div className="surface-elevated p-3.5 space-y-2 text-xs">
                <div className="flex items-center justify-between text-[11px] text-emerald-400 font-semibold">
                  <span className="flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5" /> Official Deriv Proposal
                  </span>
                  <span className="font-mono-num">Spot {proposal.spot}</span>
                </div>
                <div className="grid grid-cols-2 gap-y-1.5 pt-1 border-t border-[var(--border-subtle)]">
                  <span className="text-[var(--text-muted)]">Ask Price:</span>
                  <span className="text-right font-mono-num font-semibold">
                    {proposal.ask_price.toFixed(2)} {proposal.currency}
                  </span>
                  {proposal.payout > 0 && (
                    <>
                      <span className="text-[var(--text-muted)]">Potential Payout:</span>
                      <span className="text-right font-mono-num font-semibold text-emerald-400">
                        {proposal.payout.toFixed(2)} {proposal.currency}
                      </span>
                    </>
                  )}
                  {proposal.potentialProfit !== null && (
                    <>
                      <span className="text-[var(--text-muted)]">Net Profit:</span>
                      <span className="text-right font-mono-num font-semibold text-emerald-400">
                        +{proposal.potentialProfit.toFixed(2)} ({proposal.returnPct}%)
                      </span>
                    </>
                  )}
                </div>
                <p className="text-[11px] text-[var(--text-secondary)] pt-1.5 border-t border-[var(--border-subtle)] leading-relaxed">
                  {proposal.longcode}
                </p>
              </div>
            )}

            {/* Step 2: Open Explicit Confirmation Modal */}
            {activeAccount ? (
              <button
                id="open-confirm-trade-btn"
                type="button"
                disabled={!proposal || executing}
                onClick={() => {
                  setRealAck(false);
                  setConfirmOpen(true);
                }}
                className={`w-full py-3 px-4 rounded-lg text-white text-sm font-semibold transition-colors disabled:opacity-40 ${
                  CONTRACT_DISPLAY_LABELS[contractType]?.tone === "bear"
                    ? "bg-red-600 hover:bg-red-500"
                    : "bg-emerald-600 hover:bg-emerald-500"
                }`}
              >
                Review &amp; Confirm Trade
              </button>
            ) : (
              <Link
                href="/accounts"
                className="block w-full text-center py-2.5 px-4 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold"
              >
                Connect Deriv Account to Trade
              </Link>
            )}
          </div>
        </aside>
      </div>

      {/* Explicit Trade Confirmation Dialog */}
      {confirmOpen && proposal && activeAccount && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md surface-card p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold">Confirm Order Execution</h3>
              <button
                onClick={() => setConfirmOpen(false)}
                className="p-1 rounded hover:bg-[var(--bg-hover)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {activeAccount.accountType === "REAL" ? (
              <div className="p-3 rounded-lg bg-amber-500/15 border border-amber-500/40 text-xs text-amber-300 flex items-start gap-2">
                <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
                <div>
                  <strong>REAL-MONEY ORDER WARNING:</strong> This order will execute immediately against your live Deriv Real account ({activeAccount.derivAccountId}).
                </div>
              </div>
            ) : (
              <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-300 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>Executing on Deriv DEMO account ({activeAccount.derivAccountId}).</span>
              </div>
            )}

            <div className="surface-elevated p-3.5 text-xs space-y-1.5">
              <div className="flex justify-between">
                <span className="text-[var(--text-muted)]">Instrument</span>
                <span className="font-semibold">{activeSymbolMeta.underlying_symbol_name} ({selectedSymbol})</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--text-muted)]">Contract Type</span>
                <span className="font-semibold">{contractType}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--text-muted)]">Stake / Ask Price</span>
                <span className="font-mono-num font-semibold">
                  {proposal.ask_price.toFixed(2)} {proposal.currency}
                </span>
              </div>
              {proposal.payout > 0 && (
                <div className="flex justify-between">
                  <span className="text-[var(--text-muted)]">Potential Payout</span>
                  <span className="font-mono-num font-semibold text-emerald-400">
                    {proposal.payout.toFixed(2)} {proposal.currency}
                  </span>
                </div>
              )}
              <p className="text-[11px] text-[var(--text-secondary)] pt-2 border-t border-[var(--border-subtle)]">
                {proposal.longcode}
              </p>
            </div>

            {activeAccount.accountType === "REAL" && (
              <label className="flex items-start gap-2 text-xs text-[var(--text-secondary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={realAck}
                  onChange={(e) => setRealAck(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  I confirm this real-money trade and understand I may lose the full stake amount.
                </span>
              </label>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmOpen(false)}
                className="px-4 py-2 rounded-lg border border-[var(--border-strong)] text-xs font-medium hover:bg-[var(--bg-hover)]"
              >
                Cancel
              </button>
              <button
                id="confirm-trade-submit-btn"
                type="button"
                disabled={
                  executing || (activeAccount.accountType === "REAL" && !realAck)
                }
                onClick={executeTrade}
                className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-40 text-white text-xs font-semibold"
              >
                {executing ? "Submitting to Deriv..." : "Execute Authorized Trade"}
              </button>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}

export default function TerminalPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-[var(--bg-canvas)]" />}>
      <TerminalInner />
    </Suspense>
  );
}
