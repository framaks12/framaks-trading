export interface OhlcBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface LinePoint {
  time: number;
  value: number;
}

export function calculateSMA(
  bars: { time: number; close: number }[],
  period: number
): LinePoint[] {
  if (period <= 0 || bars.length < period) return [];
  const result: LinePoint[] = [];
  let sum = 0;
  for (let i = 0; i < bars.length; i++) {
    sum += bars[i].close;
    if (i >= period) {
      sum -= bars[i - period].close;
    }
    if (i >= period - 1) {
      result.push({ time: bars[i].time, value: Number((sum / period).toFixed(6)) });
    }
  }
  return result;
}

export function calculateEMA(
  bars: { time: number; close: number }[],
  period: number
): LinePoint[] {
  if (period <= 0 || bars.length < period) return [];
  const k = 2 / (period + 1);
  const result: LinePoint[] = [];
  let sum = 0;
  for (let i = 0; i < period; i++) {
    sum += bars[i].close;
  }
  let ema = sum / period;
  result.push({ time: bars[period - 1].time, value: Number(ema.toFixed(6)) });

  for (let i = period; i < bars.length; i++) {
    ema = bars[i].close * k + ema * (1 - k);
    result.push({ time: bars[i].time, value: Number(ema.toFixed(6)) });
  }
  return result;
}

export function calculateRSI(
  bars: { time: number; close: number }[],
  period = 14
): LinePoint[] {
  if (bars.length <= period) return [];
  const result: LinePoint[] = [];
  let gains = 0;
  let losses = 0;

  for (let i = 1; i <= period; i++) {
    const diff = bars[i].close - bars[i - 1].close;
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }

  let avgGain = gains / period;
  let avgLoss = losses / period;

  const firstRs = avgLoss === 0 ? 100 : avgGain / avgLoss;
  const firstRsi = avgLoss === 0 ? 100 : 100 - 100 / (1 + firstRs);
  result.push({ time: bars[period].time, value: Number(firstRsi.toFixed(2)) });

  for (let i = period + 1; i < bars.length; i++) {
    const diff = bars[i].close - bars[i - 1].close;
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    const rsi = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
    result.push({ time: bars[i].time, value: Number(rsi.toFixed(2)) });
  }
  return result;
}

export interface MacdPoint {
  time: number;
  macd: number;
  signal: number;
  histogram: number;
}

export function calculateMACD(
  bars: { time: number; close: number }[],
  fastPeriod = 12,
  slowPeriod = 26,
  signalPeriod = 9
): MacdPoint[] {
  const fast = calculateEMA(bars, fastPeriod);
  const slow = calculateEMA(bars, slowPeriod);
  if (slow.length === 0) return [];

  const fastMap = new Map(fast.map((p) => [p.time, p.value]));
  const macdLine: { time: number; close: number }[] = [];
  for (const s of slow) {
    const f = fastMap.get(s.time);
    if (f !== undefined) {
      macdLine.push({ time: s.time, close: f - s.value });
    }
  }

  const signalLine = calculateEMA(macdLine, signalPeriod);
  const signalMap = new Map(signalLine.map((p) => [p.time, p.value]));

  const out: MacdPoint[] = [];
  for (const m of macdLine) {
    const sig = signalMap.get(m.time);
    if (sig !== undefined) {
      out.push({
        time: m.time,
        macd: Number(m.close.toFixed(6)),
        signal: Number(sig.toFixed(6)),
        histogram: Number((m.close - sig).toFixed(6)),
      });
    }
  }
  return out;
}

export interface BollingerPoint {
  time: number;
  upper: number;
  middle: number;
  lower: number;
}

export function calculateBollingerBands(
  bars: { time: number; close: number }[],
  period = 20,
  stdDevMultiplier = 2
): BollingerPoint[] {
  if (bars.length < period) return [];
  const result: BollingerPoint[] = [];
  for (let i = period - 1; i < bars.length; i++) {
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) {
      sum += bars[j].close;
    }
    const mean = sum / period;
    let varianceSum = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const d = bars[j].close - mean;
      varianceSum += d * d;
    }
    const std = Math.sqrt(varianceSum / period);
    result.push({
      time: bars[i].time,
      upper: Number((mean + stdDevMultiplier * std).toFixed(6)),
      middle: Number(mean.toFixed(6)),
      lower: Number((mean - stdDevMultiplier * std).toFixed(6)),
    });
  }
  return result;
}
