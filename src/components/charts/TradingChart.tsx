"use client";

import React, { useEffect, useRef, useState, useCallback } from "react";
import {
  createChart,
  CandlestickSeries,
  LineSeries,
  AreaSeries,
  HistogramSeries,
  ColorType,
  LineStyle,
  CrosshairMode,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
  type IPriceLine,
} from "lightweight-charts";
import {
  BellPlus,
  Minus,
  Trash2,
  TrendingUp,
} from "lucide-react";
import {
  calculateBollingerBands,
  calculateEMA,
  calculateMACD,
  calculateRSI,
  calculateSMA,
} from "@/lib/indicators";
import type { DerivTick } from "@/lib/deriv/types";
import { useApp } from "@/components/providers/AppProvider";

export type ChartMode = "candlestick" | "line" | "area" | "tick";

interface CandleBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

interface DrawingItem {
  id: string;
  drawingType: "SUPPORT" | "RESISTANCE" | "TRENDLINE";
  label?: string | null;
  dataJson: {
    price?: number;
    p1?: { time: number; value: number };
    p2?: { time: number; value: number };
  };
}

interface AlertItem {
  id: string;
  symbol: string;
  condition: "ABOVE" | "BELOW";
  targetPrice: number;
  triggered: boolean;
}

interface TradingChartProps {
  symbol: string;
  symbolName: string;
  pipSize: number;
  liveTick?: DerivTick;
}

const TIMEFRAMES = [
  { label: "Tick", value: 0 },
  { label: "1m", value: 60 },
  { label: "2m", value: 120 },
  { label: "5m", value: 300 },
  { label: "15m", value: 900 },
  { label: "30m", value: 1800 },
  { label: "1h", value: 3600 },
  { label: "4h", value: 14400 },
  { label: "1D", value: 86400 },
];

export function TradingChart({
  symbol,
  symbolName,
  pipSize,
  liveTick,
}: TradingChartProps) {
  const { theme, pushToast } = useApp();
  const mainContainerRef = useRef<HTMLDivElement | null>(null);
  const rsiContainerRef = useRef<HTMLDivElement | null>(null);
  const macdContainerRef = useRef<HTMLDivElement | null>(null);

  const mainChartRef = useRef<IChartApi | null>(null);
  const mainSeriesRef = useRef<ISeriesApi<"Candlestick" | "Line" | "Area"> | null>(null);
  const priceLinesRef = useRef<IPriceLine[]>([]);
  const barsRef = useRef<CandleBar[]>([]);

  const [chartMode, setChartMode] = useState<ChartMode>("candlestick");
  const [granularity, setGranularity] = useState<number>(60);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Indicator toggles
  const [showSma, setShowSma] = useState(true);
  const [showEma, setShowEma] = useState(false);
  const [showBb, setShowBb] = useState(false);
  const [showRsi, setShowRsi] = useState(true);
  const [showMacd, setShowMacd] = useState(false);

  // Drawings & Alerts
  const [drawings, setDrawings] = useState<DrawingItem[]>([]);
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [toolMode, setToolMode] = useState<"NONE" | "SUPPORT" | "RESISTANCE" | "TRENDLINE">("NONE");
  const [trendFirstPoint, setTrendFirstPoint] = useState<{ time: number; value: number } | null>(null);
  const [alertInput, setAlertInput] = useState("");
  const [alertCond, setAlertCond] = useState<"ABOVE" | "BELOW">("ABOVE");
  const [renderVersion, setRenderVersion] = useState(0);

  const loadDrawingsAndAlerts = useCallback(async () => {
    const [dRes, aRes] = await Promise.all([
      fetch(`/api/drawings?symbol=${encodeURIComponent(symbol)}`),
      fetch(`/api/alerts?symbol=${encodeURIComponent(symbol)}`),
    ]);
    if (dRes.ok) {
      const d = await dRes.json();
      setDrawings(d.drawings || []);
    }
    if (aRes.ok) {
      const a = await aRes.json();
      setAlerts((a.alerts || []).filter((x: AlertItem) => !x.triggered));
    }
  }, [symbol]);

  useEffect(() => {
    loadDrawingsAndAlerts();
  }, [loadDrawingsAndAlerts]);

  // Load historical candles or ticks from official Deriv API
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    const isTickMode = granularity === 0 || chartMode === "tick";
    const style = isTickMode ? "ticks" : "candles";

    fetch(
      `/api/deriv/history?symbol=${encodeURIComponent(symbol)}&style=${style}&granularity=${granularity || 60}&count=300`
    )
      .then(async (res) => {
        const data = await res.json();
        if (!active) return;
        if (!res.ok) {
          setError(data.error || "Failed to load chart history");
          barsRef.current = [];
        } else if (style === "candles" && Array.isArray(data.candles)) {
          barsRef.current = data.candles.map(
            (c: { epoch: number; open: number; high: number; low: number; close: number }) => ({
              time: c.epoch,
              open: c.open,
              high: c.high,
              low: c.low,
              close: c.close,
            })
          );
        } else if (style === "ticks" && Array.isArray(data.ticks)) {
          // Deduplicate strictly increasing timestamps
          const dedup: CandleBar[] = [];
          let lastT = 0;
          for (const pt of data.ticks) {
            const t = pt.time <= lastT ? lastT + 1 : pt.time;
            lastT = t;
            dedup.push({
              time: t,
              open: pt.price,
              high: pt.price,
              low: pt.price,
              close: pt.price,
            });
          }
          barsRef.current = dedup;
        }
        setRenderVersion((v) => v + 1);
      })
      .catch(() => {
        if (active) setError("Network error loading historical data");
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [symbol, granularity, chartMode]);

  // Build / rebuild charts when data, theme, indicators, or drawings change
  useEffect(() => {
    const container = mainContainerRef.current;
    if (!container) return;

    const isDark = theme === "DARK";
    const bgColor = isDark ? "#10151e" : "#ffffff";
    const textColor = isDark ? "#94a3b8" : "#475569";
    const gridColor = isDark ? "rgba(148,163,184,0.08)" : "rgba(15,23,42,0.06)";

    const chart = createChart(container, {
      layout: {
        background: { type: ColorType.Solid, color: bgColor },
        textColor,
        fontFamily: "var(--font-mono), monospace",
        fontSize: 11,
      },
      grid: {
        vertLines: { color: gridColor },
        horzLines: { color: gridColor },
      },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: {
        borderColor: gridColor,
      },
      timeScale: {
        borderColor: gridColor,
        timeVisible: true,
        secondsVisible: granularity === 0 || granularity <= 60,
      },
      width: container.clientWidth,
      height: 390,
    });
    mainChartRef.current = chart;

    const bars = barsRef.current;
    const effectiveMode: ChartMode = granularity === 0 ? "tick" : chartMode;

    let series: ISeriesApi<"Candlestick" | "Line" | "Area">;
    if (effectiveMode === "candlestick") {
      series = chart.addSeries(CandlestickSeries, {
        upColor: "#10b981",
        downColor: "#ef4444",
        borderUpColor: "#10b981",
        borderDownColor: "#ef4444",
        wickUpColor: "#10b981",
        wickDownColor: "#ef4444",
        priceFormat: { type: "price", precision: pipSize, minMove: Math.pow(10, -pipSize) },
      });
      series.setData(
        bars.map((b) => ({
          time: b.time as UTCTimestamp,
          open: b.open,
          high: b.high,
          low: b.low,
          close: b.close,
        }))
      );
    } else if (effectiveMode === "area" || effectiveMode === "tick") {
      series = chart.addSeries(AreaSeries, {
        lineColor: "#0ea5e9",
        topColor: "rgba(14, 165, 233, 0.25)",
        bottomColor: "rgba(14, 165, 233, 0.0)",
        lineWidth: 2,
        priceFormat: { type: "price", precision: pipSize, minMove: Math.pow(10, -pipSize) },
      });
      series.setData(
        bars.map((b) => ({ time: b.time as UTCTimestamp, value: b.close }))
      );
    } else {
      series = chart.addSeries(LineSeries, {
        color: "#0ea5e9",
        lineWidth: 2,
        priceFormat: { type: "price", precision: pipSize, minMove: Math.pow(10, -pipSize) },
      });
      series.setData(
        bars.map((b) => ({ time: b.time as UTCTimestamp, value: b.close }))
      );
    }
    mainSeriesRef.current = series;

    // Overlay technical indicators calculated strictly from real bars
    if (showSma && bars.length >= 20) {
      const sma = calculateSMA(bars, 20);
      const smaSeries = chart.addSeries(LineSeries, {
        color: "#f59e0b",
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
      });
      smaSeries.setData(sma.map((p) => ({ time: p.time as UTCTimestamp, value: p.value })));
    }

    if (showEma && bars.length >= 50) {
      const ema = calculateEMA(bars, 50);
      const emaSeries = chart.addSeries(LineSeries, {
        color: "#38bdf8",
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
      });
      emaSeries.setData(ema.map((p) => ({ time: p.time as UTCTimestamp, value: p.value })));
    }

    if (showBb && bars.length >= 20) {
      const bb = calculateBollingerBands(bars, 20, 2);
      const upper = chart.addSeries(LineSeries, {
        color: "rgba(148,163,184,0.65)",
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        priceLineVisible: false,
        lastValueVisible: false,
      });
      const lower = chart.addSeries(LineSeries, {
        color: "rgba(148,163,184,0.65)",
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        priceLineVisible: false,
        lastValueVisible: false,
      });
      upper.setData(bb.map((p) => ({ time: p.time as UTCTimestamp, value: p.upper })));
      lower.setData(bb.map((p) => ({ time: p.time as UTCTimestamp, value: p.lower })));
    }

    // Render saved Support / Resistance / Trendline drawings
    priceLinesRef.current = [];
    for (const d of drawings) {
      if ((d.drawingType === "SUPPORT" || d.drawingType === "RESISTANCE") && d.dataJson?.price) {
        const pl = series.createPriceLine({
          price: d.dataJson.price,
          color: d.drawingType === "SUPPORT" ? "#10b981" : "#ef4444",
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: d.drawingType === "SUPPORT" ? "SUP" : "RES",
        });
        priceLinesRef.current.push(pl);
      } else if (
        d.drawingType === "TRENDLINE" &&
        d.dataJson?.p1 &&
        d.dataJson?.p2
      ) {
        const pts = [d.dataJson.p1, d.dataJson.p2].sort((a, b) => a.time - b.time);
        if (pts[0].time < pts[1].time) {
          const tl = chart.addSeries(LineSeries, {
            color: "#38bdf8",
            lineWidth: 2,
            priceLineVisible: false,
            lastValueVisible: false,
          });
          tl.setData([
            { time: pts[0].time as UTCTimestamp, value: pts[0].value },
            { time: pts[1].time as UTCTimestamp, value: pts[1].value },
          ]);
        }
      }
    }

    // Render active Price Alert lines
    for (const a of alerts) {
      const pl = series.createPriceLine({
        price: a.targetPrice,
        color: "#f59e0b",
        lineWidth: 1,
        lineStyle: LineStyle.Dotted,
        axisLabelVisible: true,
        title: `ALERT ${a.condition === "ABOVE" ? "↑" : "↓"}`,
      });
      priceLinesRef.current.push(pl);
    }

    // Click-to-draw handler
    chart.subscribeClick(async (param) => {
      if (toolMode === "NONE" || !param.point || !param.time) return;
      const price = series.coordinateToPrice(param.point.y);
      if (price === null || price === undefined) return;
      const roundedPrice = Number(price.toFixed(pipSize));
      const clickTime = Number(param.time);

      if (toolMode === "SUPPORT" || toolMode === "RESISTANCE") {
        const res = await fetch("/api/drawings", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            symbol,
            drawingType: toolMode,
            label: `${toolMode} @ ${roundedPrice}`,
            data: { price: roundedPrice },
          }),
        });
        if (res.ok) {
          setToolMode("NONE");
          await loadDrawingsAndAlerts();
          pushToast({
            title: `${toolMode} Line Placed`,
            message: `${symbol} @ ${roundedPrice}`,
            severity: "INFO",
          });
        }
      } else if (toolMode === "TRENDLINE") {
        if (!trendFirstPoint) {
          setTrendFirstPoint({ time: clickTime, value: roundedPrice });
          pushToast({
            title: "Trendline Point 1 Set",
            message: "Click a second point on the chart to complete the trendline.",
            severity: "INFO",
          });
        } else {
          const res = await fetch("/api/drawings", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              symbol,
              drawingType: "TRENDLINE",
              label: "Trendline",
              data: { p1: trendFirstPoint, p2: { time: clickTime, value: roundedPrice } },
            }),
          });
          setTrendFirstPoint(null);
          setToolMode("NONE");
          if (res.ok) {
            await loadDrawingsAndAlerts();
          }
        }
      }
    });

    chart.timeScale().fitContent();

    // Optional RSI (14) sub-chart
    let rsiChart: IChartApi | null = null;
    if (showRsi && rsiContainerRef.current && bars.length > 15) {
      rsiChart = createChart(rsiContainerRef.current, {
        layout: { background: { type: ColorType.Solid, color: bgColor }, textColor, fontSize: 10 },
        grid: { vertLines: { color: gridColor }, horzLines: { color: gridColor } },
        rightPriceScale: { borderColor: gridColor },
        timeScale: { borderColor: gridColor, timeVisible: true },
        width: rsiContainerRef.current.clientWidth,
        height: 110,
      });
      const rsiSeries = rsiChart.addSeries(LineSeries, {
        color: "#0ea5e9",
        lineWidth: 1,
      });
      const rsiData = calculateRSI(bars, 14);
      rsiSeries.setData(rsiData.map((p) => ({ time: p.time as UTCTimestamp, value: p.value })));
      rsiSeries.createPriceLine({ price: 70, color: "rgba(239,68,68,0.5)", lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: false, title: "70" });
      rsiSeries.createPriceLine({ price: 30, color: "rgba(16,185,129,0.5)", lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: false, title: "30" });
      rsiChart.timeScale().fitContent();
    }

    // Optional MACD (12, 26, 9) sub-chart
    let macdChart: IChartApi | null = null;
    if (showMacd && macdContainerRef.current && bars.length > 36) {
      macdChart = createChart(macdContainerRef.current, {
        layout: { background: { type: ColorType.Solid, color: bgColor }, textColor, fontSize: 10 },
        grid: { vertLines: { color: gridColor }, horzLines: { color: gridColor } },
        rightPriceScale: { borderColor: gridColor },
        timeScale: { borderColor: gridColor, timeVisible: true },
        width: macdContainerRef.current.clientWidth,
        height: 115,
      });
      const macdData = calculateMACD(bars, 12, 26, 9);
      const hist = macdChart.addSeries(HistogramSeries, {});
      hist.setData(
        macdData.map((p) => ({
          time: p.time as UTCTimestamp,
          value: p.histogram,
          color: p.histogram >= 0 ? "rgba(16,185,129,0.65)" : "rgba(239,68,68,0.65)",
        }))
      );
      const macdLine = macdChart.addSeries(LineSeries, { color: "#0ea5e9", lineWidth: 1, priceLineVisible: false });
      macdLine.setData(macdData.map((p) => ({ time: p.time as UTCTimestamp, value: p.macd })));
      const sigLine = macdChart.addSeries(LineSeries, { color: "#f59e0b", lineWidth: 1, priceLineVisible: false });
      sigLine.setData(macdData.map((p) => ({ time: p.time as UTCTimestamp, value: p.signal })));
      macdChart.timeScale().fitContent();
    }

    const handleResize = () => {
      if (mainContainerRef.current) {
        chart.applyOptions({ width: mainContainerRef.current.clientWidth });
      }
      if (rsiChart && rsiContainerRef.current) {
        rsiChart.applyOptions({ width: rsiContainerRef.current.clientWidth });
      }
      if (macdChart && macdContainerRef.current) {
        macdChart.applyOptions({ width: macdContainerRef.current.clientWidth });
      }
    };
    window.addEventListener("resize", handleResize);

    return () => {
      window.removeEventListener("resize", handleResize);
      chart.remove();
      rsiChart?.remove();
      macdChart?.remove();
      mainChartRef.current = null;
      mainSeriesRef.current = null;
    };
  }, [
    renderVersion,
    theme,
    chartMode,
    granularity,
    pipSize,
    showSma,
    showEma,
    showBb,
    showRsi,
    showMacd,
    drawings,
    alerts,
    toolMode,
    trendFirstPoint,
    symbol,
    loadDrawingsAndAlerts,
    pushToast,
  ]);

  // Apply real-time Deriv ticks directly onto the live chart series!
  useEffect(() => {
    if (!liveTick || liveTick.symbol !== symbol || !mainSeriesRef.current) return;
    const bars = barsRef.current;
    if (bars.length === 0) return;

    const quote = liveTick.quote;
    const epoch = liveTick.epoch;
    const effectiveMode: ChartMode = granularity === 0 ? "tick" : chartMode;

    if (effectiveMode === "tick") {
      const last = bars[bars.length - 1];
      const nextT = epoch <= last.time ? last.time + 1 : epoch;
      bars.push({ time: nextT, open: quote, high: quote, low: quote, close: quote });
      if (bars.length > 500) bars.shift();
      try {
        mainSeriesRef.current.update({ time: nextT as UTCTimestamp, value: quote });
      } catch {}
    } else {
      const bucket = Math.floor(epoch / granularity) * granularity;
      const last = bars[bars.length - 1];
      let updated: CandleBar;
      if (bucket === last.time) {
        updated = {
          time: last.time,
          open: last.open,
          high: Math.max(last.high, quote),
          low: Math.min(last.low, quote),
          close: quote,
        };
        bars[bars.length - 1] = updated;
      } else if (bucket > last.time) {
        updated = {
          time: bucket,
          open: quote,
          high: quote,
          low: quote,
          close: quote,
        };
        bars.push(updated);
      } else {
        return;
      }

      try {
        if (effectiveMode === "candlestick") {
          mainSeriesRef.current.update({
            time: updated.time as UTCTimestamp,
            open: updated.open,
            high: updated.high,
            low: updated.low,
            close: updated.close,
          });
        } else {
          mainSeriesRef.current.update({
            time: updated.time as UTCTimestamp,
            value: updated.close,
          });
        }
      } catch {}
    }
  }, [liveTick, symbol, granularity, chartMode]);

  const handleCreateAlert = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetPrice = Number(alertInput);
    if (!targetPrice || targetPrice <= 0) return;
    const res = await fetch("/api/alerts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        symbol,
        symbolName,
        condition: alertCond,
        targetPrice,
      }),
    });
    if (res.ok) {
      setAlertInput("");
      await loadDrawingsAndAlerts();
      pushToast({
        title: "Price Alert Set",
        message: `${symbol} ${alertCond} ${targetPrice}`,
        severity: "SUCCESS",
      });
    }
  };

  const clearDrawings = async () => {
    await fetch(`/api/drawings?symbol=${encodeURIComponent(symbol)}`, {
      method: "DELETE",
    });
    await loadDrawingsAndAlerts();
  };

  return (
    <div className="surface-card overflow-hidden">
      {/* Chart Toolbar */}
      <div className="px-3 py-2 border-b border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2">
        {/* Timeframes */}
        <div className="flex items-center gap-1 flex-wrap">
          {TIMEFRAMES.map((tf) => (
            <button
              key={tf.label}
              onClick={() => {
                setGranularity(tf.value);
                if (tf.value === 0) setChartMode("tick");
                else if (chartMode === "tick") setChartMode("candlestick");
              }}
              className={`px-2 py-1 rounded text-[11px] font-mono-num font-medium transition-colors ${
                granularity === tf.value
                  ? "bg-sky-500/20 text-sky-400"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              {tf.label}
            </button>
          ))}
        </div>

        {/* Chart Type + Indicators */}
        <div className="flex items-center gap-1.5 flex-wrap">
          {(["candlestick", "line", "area"] as const).map((m) => (
            <button
              key={m}
              onClick={() => {
                if (granularity === 0) setGranularity(60);
                setChartMode(m);
              }}
              className={`px-2 py-1 rounded text-[11px] capitalize ${
                chartMode === m && granularity > 0
                  ? "bg-[var(--bg-hover)] text-[var(--text-primary)] font-semibold"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
            >
              {m === "candlestick" ? "Candles" : m}
            </button>
          ))}

          <span className="text-[var(--border-strong)] mx-0.5">|</span>

          {[
            { label: "SMA20", on: showSma, toggle: () => setShowSma((s) => !s) },
            { label: "EMA50", on: showEma, toggle: () => setShowEma((s) => !s) },
            { label: "BB", on: showBb, toggle: () => setShowBb((s) => !s) },
            { label: "RSI", on: showRsi, toggle: () => setShowRsi((s) => !s) },
            { label: "MACD", on: showMacd, toggle: () => setShowMacd((s) => !s) },
          ].map((ind) => (
            <button
              key={ind.label}
              onClick={ind.toggle}
              className={`px-2 py-1 rounded text-[11px] font-mono-num ${
                ind.on
                  ? "bg-amber-500/15 text-amber-400 font-semibold"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
            >
              {ind.label}
            </button>
          ))}
        </div>
      </div>

      {/* Drawing Tools & Quick Price Alert Strip */}
      <div className="px-3 py-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex items-center gap-1.5">
          <span className="text-[var(--text-muted)] mr-1">Draw:</span>
          <button
            onClick={() => setToolMode(toolMode === "SUPPORT" ? "NONE" : "SUPPORT")}
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border ${
              toolMode === "SUPPORT"
                ? "border-emerald-500 bg-emerald-500/15 text-emerald-400"
                : "border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Minus className="w-3 h-3" /> Support
          </button>
          <button
            onClick={() => setToolMode(toolMode === "RESISTANCE" ? "NONE" : "RESISTANCE")}
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border ${
              toolMode === "RESISTANCE"
                ? "border-red-500 bg-red-500/15 text-red-400"
                : "border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Minus className="w-3 h-3" /> Resistance
          </button>
          <button
            onClick={() => {
              setTrendFirstPoint(null);
              setToolMode(toolMode === "TRENDLINE" ? "NONE" : "TRENDLINE");
            }}
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border ${
              toolMode === "TRENDLINE"
                ? "border-sky-500 bg-sky-500/15 text-sky-400"
                : "border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <TrendingUp className="w-3 h-3" /> Trendline
          </button>
          {drawings.length > 0 && (
            <button
              onClick={clearDrawings}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-red-400 hover:bg-red-500/10"
              title="Clear saved chart drawings for this symbol"
            >
              <Trash2 className="w-3 h-3" /> Clear ({drawings.length})
            </button>
          )}
          {toolMode !== "NONE" && (
            <span className="text-sky-400 ml-1">
              Click chart to place {toolMode.toLowerCase()}
              {toolMode === "TRENDLINE" && trendFirstPoint ? " (point 2)" : ""}
            </span>
          )}
        </div>

        <form onSubmit={handleCreateAlert} className="flex items-center gap-1.5">
          <BellPlus className="w-3.5 h-3.5 text-amber-400" />
          <select
            value={alertCond}
            onChange={(e) => setAlertCond(e.target.value as "ABOVE" | "BELOW")}
            className="bg-[var(--bg-canvas)] border border-[var(--border-strong)] rounded px-1.5 py-0.5 text-[11px]"
          >
            <option value="ABOVE">Above</option>
            <option value="BELOW">Below</option>
          </select>
          <input
            type="number"
            step="any"
            value={alertInput}
            onChange={(e) => setAlertInput(e.target.value)}
            placeholder={liveTick ? liveTick.quote.toFixed(pipSize) : "Price"}
            className="w-24 bg-[var(--bg-canvas)] border border-[var(--border-strong)] rounded px-2 py-0.5 text-[11px] font-mono-num"
          />
          <button
            type="submit"
            className="px-2 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-400 font-semibold"
          >
            Set Alert
          </button>
        </form>
      </div>

      {/* Chart Canvas Area */}
      <div className="relative">
        {loading && (
          <div className="absolute inset-0 z-10 bg-[var(--bg-surface)]/80 flex items-center justify-center text-xs text-[var(--text-secondary)]">
            Loading live Deriv historical candles for {symbol}...
          </div>
        )}
        {error && (
          <div className="p-4 text-xs text-red-400 bg-red-500/10">{error}</div>
        )}
        <div ref={mainContainerRef} className="w-full" />

        {showRsi && (
          <div className="border-t border-[var(--border-subtle)]">
            <div className="px-3 py-1 text-[10px] font-mono-num text-[var(--text-muted)]">
              RSI (14)
            </div>
            <div ref={rsiContainerRef} className="w-full" />
          </div>
        )}

        {showMacd && (
          <div className="border-t border-[var(--border-subtle)]">
            <div className="px-3 py-1 text-[10px] font-mono-num text-[var(--text-muted)]">
              MACD (12, 26, 9)
            </div>
            <div ref={macdContainerRef} className="w-full" />
          </div>
        )}
      </div>
    </div>
  );
}
