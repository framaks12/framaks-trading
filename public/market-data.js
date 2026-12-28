(() => {
  const SYMBOL = 'R_100';
  const ENDPOINT = 'wss://api.derivws.com/trading/v1/options/ws/public';

  const chart = document.querySelector('.chart');
  const indicators = document.getElementById('indicators');

  if (!chart || !indicators) return;

  const label = chart.querySelector('.chart-label');
  const svg = chart.querySelector('svg');
  const ns = 'http://www.w3.org/2000/svg';

  let socket;
  let reconnectTimer;
  let prices = [];
  let ticks = [];
  let lastEpoch = 0;

  // Independent multi-timeframe candle analysis
  const candleTimeframe = document.getElementById('candle-timeframe');
  const candleStatus = document.getElementById('candle-status');

  let candleSubscriptionId = null;
  let candleRequestId = 200;
  let activeCandleRequestId = null;
  let candleSeries = [];

  function candleElement(id) {
    return document.getElementById(id);
  }

  function candleEma(values, period) {
    if (values.length < period) return null;

    const multiplier = 2 / (period + 1);
    let result = values.slice(0, period)
      .reduce((a, b) => a + b, 0) / period;

    for (let i = period; i < values.length; i++) {
      result = (values[i] - result) * multiplier + result;
    }

    return result;
  }

  function candleRsi(values, period = 14) {
    if (values.length <= period) return null;

    let gains = 0;
    let losses = 0;

    for (let i = values.length - period; i < values.length; i++) {
      const change = values[i] - values[i - 1];
      if (change > 0) gains += change;
      else losses -= change;
    }

    if (gains === 0 && losses === 0) return 50;
    if (losses === 0) return 100;

    return 100 - (100 / (1 + gains / losses));
  }

  function renderCandleAnalysis() {
    if (!candleSeries.length) return;

    const last = candleSeries[candleSeries.length - 1];
    const closes = candleSeries.map(item => item.close);

    const direction = last.close > last.open
      ? 'Bullish'
      : last.close < last.open
        ? 'Bearish'
        : 'Doji';

    const ema9 = candleEma(closes, 9);
    const ema21 = candleEma(closes, 21);
    const ema50 = candleEma(closes, 50);
    const rsi14 = candleRsi(closes, 14);

    const directionEl = candleElement('candle-direction');
    const trendEl = candleElement('candle-ema-trend');
    const rsiEl = candleElement('candle-rsi');

    if (directionEl) directionEl.textContent = direction;

    if (trendEl) {
      trendEl.textContent = ema50 === null
        ? 'Collecting candles'
        : ema9 > ema21 && ema21 > ema50
          ? 'Bullish'
          : ema9 < ema21 && ema21 < ema50
            ? 'Bearish'
            : 'Neutral';
    }

    if (rsiEl) {
      rsiEl.textContent = rsi14 === null
        ? 'Collecting'
        : rsi14.toFixed(2);
    }

    [
      ['candle-open', last.open],
      ['candle-high', last.high],
      ['candle-low', last.low],
      ['candle-close', last.close]
    ].forEach(([id, value]) => {
      const element = candleElement(id);
      if (element) element.textContent = Number(value).toFixed(2);
    });

    if (candleStatus) {
      const seconds = Number(candleTimeframe.value);
      const timeframe = {
        60: '1 Minute',
        300: '5 Minutes',
        900: '15 Minutes',
        3600: '1 Hour'
      }[seconds] || seconds + ' seconds';

      candleStatus.textContent =
        'LIVE · ' + timeframe + ' · ' +
        candleSeries.length + ' candles loaded. ' +
        'Indicators use available candle closes.';
    }
  }

  function requestCandleData() {
    if (!socket || socket.readyState !== WebSocket.OPEN ||
        !candleTimeframe) return;

    if (candleSubscriptionId) {
      socket.send(JSON.stringify({
        forget: candleSubscriptionId
      }));
      candleSubscriptionId = null;
    }

    candleSeries = [];
    activeCandleRequestId = ++candleRequestId;

    if (candleStatus) {
      candleStatus.textContent = 'Loading candle history...';
    }

    socket.send(JSON.stringify({
      ticks_history: SYMBOL,
      adjust_start_time: 1,
      count: 100,
      end: 'latest',
      style: 'candles',
      granularity: Number(candleTimeframe.value),
      subscribe: 1,
      req_id: activeCandleRequestId
    }));
  }

  if (candleTimeframe) {
    candleTimeframe.addEventListener('change', requestCandleData);
  }


  // Independent four-timeframe consensus feeds
  const consensusIntervals = [
    { seconds: 60, label: '1 Minute', reqId: 401 },
    { seconds: 300, label: '5 Minutes', reqId: 402 },
    { seconds: 900, label: '15 Minutes', reqId: 403 },
    { seconds: 3600, label: '1 Hour', reqId: 404 }
  ];

  const consensusData = {};
  consensusIntervals.forEach(item => {
    consensusData[item.seconds] = {
      candles: [],
      subscriptionId: null,
      reqId: item.reqId
    };
  });

  function renderConfidence() {
    const scoreEl = candleElement('confidence-score');
    const directionEl = candleElement('confidence-direction');
    const emaEl = candleElement('confidence-ema');
    const rsiEl = candleElement('confidence-rsi');
    const reasonEl = candleElement('confidence-reason');

    const readings = consensusIntervals.map(item => {
      const candles = consensusData[item.seconds].candles;
      if (candles.length < 50) return null;

      const closes = candles.map(c => c.close);
      const e9 = candleEma(closes, 9);
      const e21 = candleEma(closes, 21);
      const e50 = candleEma(closes, 50);
      const rsi = candleRsi(closes, 14);

      if (e9 === null || e21 === null || e50 === null ||
          rsi === null || !Number.isFinite(rsi)) return null;

      let trend = 'Neutral';
      if (e9 > e21 && e21 > e50) trend = 'Bullish';
      if (e9 < e21 && e21 < e50) trend = 'Bearish';

      return { trend, rsi };
    });

    if (readings.some(item => item === null)) {
      if (scoreEl) scoreEl.textContent = 'Collecting data';
      if (directionEl) directionEl.textContent = 'Waiting';
      if (emaEl) emaEl.textContent = '—';
      if (rsiEl) rsiEl.textContent = '—';
      if (reasonEl) reasonEl.textContent =
        'Waiting for four complete EMA and RSI readings.';
      return;
    }

    const bullish = readings.filter(x => x.trend === 'Bullish').length;
    const bearish = readings.filter(x => x.trend === 'Bearish').length;

    const direction = bullish >= 3 ? 'Bullish'
      : bearish >= 3 ? 'Bearish'
      : 'Mixed';

    const emaMatches = direction === 'Bullish' ? bullish
      : direction === 'Bearish' ? bearish
      : 0;

    const rsiMatches = direction === 'Bullish'
      ? readings.filter(x => x.rsi > 50 && x.rsi < 70).length
      : direction === 'Bearish'
        ? readings.filter(x => x.rsi > 30 && x.rsi < 50).length
        : 0;

    const emaScore = emaMatches / 4 * 100;
    const rsiScore = rsiMatches / 4 * 100;
    const totalScore = Math.round(emaScore * 0.60 + rsiScore * 0.40);

    if (scoreEl) scoreEl.textContent = totalScore + ' / 100';
    if (directionEl) directionEl.textContent = direction;
    if (emaEl) emaEl.textContent = emaMatches + ' / 4';
    if (rsiEl) rsiEl.textContent = rsiMatches + ' / 4';

    if (reasonEl) {
      reasonEl.textContent =
        'EMA agreement: ' + emaMatches + '/4. RSI alignment: ' +
        rsiMatches + '/4. Weighted technical alignment: ' +
        totalScore + '/100. ' +
        (direction === 'Mixed'
          ? 'No dominant EMA direction.'
          : 'Oversold/overbought readings are excluded from supportive RSI alignment.');
    }
  }

  function renderConsensus() {
    const rows = [];
    let bullish = 0;
    let bearish = 0;
    let neutral = 0;
    let ready = 0;

    consensusIntervals.forEach(item => {
      const data = consensusData[item.seconds];
      const candles = data.candles;
      let trend = 'Collecting';
      let rsiText = '—';
      let closeText = '—';

      if (candles.length) {
        const closes = candles.map(c => c.close);
        const last = candles[candles.length - 1];
        closeText = last.close.toFixed(2);

        const e9 = candleEma(closes, 9);
        const e21 = candleEma(closes, 21);
        const e50 = candleEma(closes, 50);
        const rsi = candleRsi(closes, 14);

        if (rsi !== null) rsiText = rsi.toFixed(2);

        if (e9 !== null && e21 !== null && e50 !== null) {
          if (e9 > e21 && e21 > e50) {
            trend = 'Bullish';
            bullish++;
            ready++;
          } else if (e9 < e21 && e21 < e50) {
            trend = 'Bearish';
            bearish++;
            ready++;
          } else {
            trend = 'Neutral';
            neutral++;
            ready++;
          }
        }
      }

      rows.push([
        item.label,
        trend,
        rsiText,
        closeText,
        String(candles.length)
      ]);
    });

    const body = candleElement('consensus-history');
    if (body) {
      body.replaceChildren();
      rows.forEach(cells => {
        const tr = document.createElement('tr');
        cells.forEach(val => {
          const td = document.createElement('td');
          td.textContent = val;
          tr.appendChild(td);
        });
        body.appendChild(tr);
      });
    }

    const direction = candleElement('consensus-direction');
    const alignment = candleElement('consensus-alignment');
    const bullishEl = candleElement('consensus-bullish');
    const bearishEl = candleElement('consensus-bearish');
    const statusEl = candleElement('consensus-status');

    if (bullishEl) bullishEl.textContent = bullish;
    if (bearishEl) bearishEl.textContent = bearish;

    if (alignment) {
      alignment.textContent = ready + ' / 4';
    }

    let result = 'Collecting data';

    if (ready === 4) {
      if (bullish === 4) result = 'Strong Bullish';
      else if (bearish === 4) result = 'Strong Bearish';
      else if (bullish >= 3) result = 'Bullish';
      else if (bearish >= 3) result = 'Bearish';
      else result = 'Mixed';
    }

    if (direction) direction.textContent = result;

    if (statusEl) {
      statusEl.textContent = ready === 4
        ? 'All four timeframe feeds are ready. Neutral trends: ' + neutral + '.'
        : 'Waiting for sufficient candle history. ' + ready + ' of 4 timeframes ready.';
    }

    renderConfidence();
  }

  function requestConsensusData() {
    if (!socket || socket.readyState !== WebSocket.OPEN) return;

    consensusIntervals.forEach(item => {
      const data = consensusData[item.seconds];

      data.candles = [];
      data.subscriptionId = null;

      socket.send(JSON.stringify({
        ticks_history: SYMBOL,
        adjust_start_time: 1,
        count: 100,
        end: 'latest',
        style: 'candles',
        granularity: item.seconds,
        subscribe: 1,
        req_id: item.reqId
      }));
    });

    renderConsensus();
  }

  function handleConsensusCandles(response) {
    const item = consensusIntervals.find(
      entry => entry.reqId === response.req_id
    );

    if (!item || !Array.isArray(response.candles)) return false;

    const data = consensusData[item.seconds];

    if (response.subscription && response.subscription.id) {
      data.subscriptionId = response.subscription.id;
    }

    const merged = new Map(
      data.candles.map(c => [c.epoch, c])
    );

    response.candles.forEach(c => {
      const candle = {
        epoch: Number(c.epoch),
        open: Number(c.open),
        high: Number(c.high),
        low: Number(c.low),
        close: Number(c.close)
      };

      if (
        Number.isFinite(candle.epoch) &&
        Number.isFinite(candle.open) &&
        Number.isFinite(candle.high) &&
        Number.isFinite(candle.low) &&
        Number.isFinite(candle.close)
      ) {
        merged.set(candle.epoch, candle);
      }
    });

    data.candles = Array.from(merged.values())
      .sort((a, b) => a.epoch - b.epoch)
      .slice(-100);

    renderConsensus();
    return true;
  }

  function handleConsensusOhlc(response) {
    if (!response.ohlc) return false;
    const item = consensusIntervals.find(
      entry => entry.reqId === response.req_id ||
        (response.subscription && consensusData[entry.seconds].subscriptionId === response.subscription.id)
    );
    if (!item) return false;

    const ohlc = response.ohlc;
    const candle = {
      epoch: Number(ohlc.open_time),
      open: Number(ohlc.open),
      high: Number(ohlc.high),
      low: Number(ohlc.low),
      close: Number(ohlc.close)
    };
    if (
      !Number.isFinite(candle.epoch) ||
      !Number.isFinite(candle.open) ||
      !Number.isFinite(candle.high) ||
      !Number.isFinite(candle.low) ||
      !Number.isFinite(candle.close)
    ) {
      return true;
    }

    const data = consensusData[item.seconds];
    const merged = new Map(data.candles.map(c => [c.epoch, c]));
    merged.set(candle.epoch, candle);
    data.candles = Array.from(merged.values())
      .sort((a, b) => a.epoch - b.epoch)
      .slice(-100);

    renderConsensus();
    return true;
  }

  const status = document.createElement('div');
  status.className = 'small';
  status.id = 'market-feed-status';
  status.textContent = 'Connecting to Deriv market feed...';
  chart.prepend(status);

  const quote = document.createElement('div');
  quote.className = 'metric';
  quote.id = 'live-market-price';
  quote.textContent = '—';
  chart.prepend(quote);

  function setStatus(message) {
    status.textContent = message;
  }

  function ema(period) {
    if (prices.length < period) return null;
    const multiplier = 2 / (period + 1);
    let value = prices.slice(0, period)
      .reduce((a, b) => a + b, 0) / period;

    for (let i = period; i < prices.length; i++) {
      value = (prices[i] - value) * multiplier + value;
    }
    return value;
  }

  function rsi(period = 14) {
    if (prices.length <= period) return null;

    let gains = 0;
    let losses = 0;

    for (let i = prices.length - period; i < prices.length; i++) {
      const change = prices[i] - prices[i - 1];
      if (change > 0) gains += change;
      else losses -= change;
    }

    if (gains === 0 && losses === 0) return 50;
    if (losses === 0) return 100;

    const rs = gains / losses;
    return 100 - (100 / (1 + rs));
  }

  const SIGNAL_HISTORY_KEY = 'framaks_signal_accuracy_v1';
  let signalData = { records: [], pending: [], lastBias: null };
  let signalSequence = 0;

  try {
    const saved = JSON.parse(localStorage.getItem(SIGNAL_HISTORY_KEY) || 'null');
    if (saved && Array.isArray(saved.records) && Array.isArray(saved.pending)) {
      const now = Date.now();
      const freshPendingIds = new Set(
        saved.records
          .filter(r => r.result === 'PENDING' && r.time && (now - new Date(r.time).getTime()) <= 60000)
          .map(r => r.id)
      );
      saved.pending = saved.pending.filter(p => freshPendingIds.has(p.id));
      signalData = saved;
    }
  } catch (error) {
    console.warn('Could not load signal history:', error);
  }


  // Independent experimental V100 quality filter
  const FILTER_HISTORY_KEY = 'framaks_v100_quality_filter_v1';
  let filterData = {
    records: [],
    pending: [],
    candidate: null,
    stableTicks: 0,
    lastEmittedBias: null,
    sequence: 0
  };

  try {
    const savedFilter = JSON.parse(
      localStorage.getItem(FILTER_HISTORY_KEY) || 'null'
    );
    if (savedFilter && Array.isArray(savedFilter.records) &&
        Array.isArray(savedFilter.pending)) {
      const now = Date.now();
      const freshIds = new Set(
        savedFilter.records
          .filter(r => r.result === 'PENDING' && r.time && (now - new Date(r.time).getTime()) <= 60000)
          .map(r => r.id)
      );
      savedFilter.pending = savedFilter.pending.filter(p => freshIds.has(p.id));
      filterData = { ...filterData, ...savedFilter };
    }
  } catch (error) {
    console.warn('Could not load quality filter history:', error);
  }

  function saveQualityFilter() {
    filterData.records = filterData.records.slice(-1000);
    const ids = new Set(filterData.records.map(x => x.id));
    filterData.pending = filterData.pending.filter(x => ids.has(x.id));

    try {
      localStorage.setItem(
        FILTER_HISTORY_KEY,
        JSON.stringify(filterData)
      );
    } catch (error) {
      console.warn('Could not save quality filter history:', error);
    }
  }

  function renderQualityFilter() {
    const records = filterData.records;

    const generated = records.length;
    const correct = records.filter(x => x.result === 'CORRECT').length;
    const incorrect = records.filter(x => x.result === 'INCORRECT').length;
    const flat = records.filter(x => x.result === 'FLAT').length;
    const pending = records.filter(x => x.result === 'PENDING').length;
    const evaluated = correct + incorrect + flat;
    const directionalTotal = correct + incorrect;

    const values = {
      'filter-generated': generated,
      'filter-evaluated': evaluated,
      'filter-pending': pending,
      'filter-correct': correct,
      'filter-incorrect': incorrect,
      'filter-flat': flat
    };

    Object.entries(values).forEach(([id, value]) => {
      const element = document.getElementById(id);
      if (element) element.textContent = String(value);
    });

    const accuracyEl = document.getElementById('filter-accuracy');
    if (accuracyEl) {
      accuracyEl.textContent = directionalTotal
        ? (correct / directionalTotal * 100).toFixed(1) + '%'
        : '—';
    }

    const body = document.getElementById('filter-history-body');

    if (body) {
      body.replaceChildren();

      const recent = records.slice(-20).reverse();

      if (!recent.length) {
        const row = document.createElement('tr');
        const cell = document.createElement('td');
        cell.colSpan = 5;
        cell.className = 'muted';
        cell.textContent = 'No filtered signals recorded yet.';
        row.appendChild(cell);
        body.appendChild(row);
      } else {
        recent.forEach(item => {
          const row = document.createElement('tr');

          const values = [
            item.time ? new Date(item.time).toLocaleTimeString() : '—',
            item.bias || '—',
            Number.isFinite(Number(item.entry))
              ? Number(item.entry).toFixed(2) : '—',
            item.after5 === null || item.after5 === undefined
              ? 'Pending'
              : Number(item.after5).toFixed(2),
            item.result || 'PENDING'
          ];

          values.forEach(value => {
            const cell = document.createElement('td');
            cell.textContent = String(value);
            row.appendChild(cell);
          });

          body.appendChild(row);
        });
      }
    }
  }

  function trackQualityFilter(snapshot, price) {
    // Evaluate previously accepted signals after five subsequent ticks.
    filterData.pending.forEach(pending => {
      pending.ticksRemaining--;

      if (pending.ticksRemaining <= 0) {
        const record = filterData.records.find(x => x.id === pending.id);
        if (!record) return;

        record.after5 = price;

        if (price === record.entry) {
          record.result = 'FLAT';
        } else if (
          (record.bias === 'Bullish' && price > record.entry) ||
          (record.bias === 'Bearish' && price < record.entry)
        ) {
          record.result = 'CORRECT';
        } else {
          record.result = 'INCORRECT';
        }
      }
    });

    filterData.pending = filterData.pending.filter(
      x => x.ticksRemaining > 0
    );

    const direction =
      snapshot.ema9 > snapshot.ema21 &&
      snapshot.ema21 > snapshot.ema50
        ? 'Bullish'
        : snapshot.ema9 < snapshot.ema21 &&
          snapshot.ema21 < snapshot.ema50
          ? 'Bearish'
          : 'Neutral';

    const directionEl = document.getElementById('filter-direction');
    const decisionEl = document.getElementById('filter-decision');
    const reasonEl = document.getElementById('filter-reason');

    let reason = 'Waiting for confirmation.';
    let qualifies = false;

    const separation = Math.min(
      Math.abs(snapshot.ema9 - snapshot.ema21),
      Math.abs(snapshot.ema21 - snapshot.ema50)
    ) / Math.max(Math.abs(price), 0.000001) * 100;

    const enoughMomentum = prices.length >= 6;
    const momentumStart = enoughMomentum
      ? prices[prices.length - 6]
      : null;

    const momentumUp = enoughMomentum && price > momentumStart;
    const momentumDown = enoughMomentum && price < momentumStart;

    if (direction === 'Neutral') {
      reason = 'EMA alignment is neutral. No filtered signal.';
      filterData.candidate = null;
      filterData.stableTicks = 0;
      filterData.lastEmittedBias = null;
    } else if (separation < 0.01) {
      reason = 'EMA separation below the experimental 0.01% threshold.';
      filterData.candidate = null;
      filterData.stableTicks = 0;
    } else if (
      direction === 'Bullish' &&
      !(snapshot.rsi14 >= 50 && snapshot.rsi14 <= 68)
    ) {
      reason = 'Bullish RSI must be between 50 and 68.';
      filterData.candidate = null;
      filterData.stableTicks = 0;
    } else if (
      direction === 'Bearish' &&
      !(snapshot.rsi14 >= 32 && snapshot.rsi14 <= 50)
    ) {
      reason = 'Bearish RSI must be between 32 and 50.';
      filterData.candidate = null;
      filterData.stableTicks = 0;
    } else if (!enoughMomentum) {
      reason = 'Collecting six prices for momentum confirmation.';
      filterData.candidate = null;
      filterData.stableTicks = 0;
    } else if (
      (direction === 'Bullish' && !momentumUp) ||
      (direction === 'Bearish' && !momentumDown)
    ) {
      reason = 'Five-tick price momentum does not confirm direction.';
      filterData.candidate = null;
      filterData.stableTicks = 0;
    } else {
      qualifies = true;
      reason = 'Conditions pass. Checking three-tick stability.';

      if (filterData.candidate === direction) {
        filterData.stableTicks++;
      } else {
        filterData.candidate = direction;
        filterData.stableTicks = 1;
      }

      if (filterData.stableTicks >= 3) {
        reason = 'All experimental conditions confirmed for three ticks.';
        if (filterData.lastEmittedBias !== direction) {
          const item = {
            id: Date.now() + '-filter-' + (++filterData.sequence),
            time: new Date().toISOString(),
            bias: direction,
            entry: price,
            after5: null,
            result: 'PENDING',
            ema9: snapshot.ema9,
            ema21: snapshot.ema21,
            ema50: snapshot.ema50,
            rsi14: snapshot.rsi14
          };

          filterData.records.push(item);
          filterData.pending.push({
            id: item.id,
            ticksRemaining: 5
          });

          filterData.lastEmittedBias = direction;
          reason = 'FILTERED SIGNAL RECORDED. Evaluating after five ticks.';
        }
      }
    }

    if (directionEl) {
      directionEl.textContent = direction;
    }
    if (decisionEl) {
      decisionEl.textContent = qualifies &&
        filterData.stableTicks >= 3 ? 'PASS' : 'WAIT';
    }
    if (reasonEl) reasonEl.textContent = reason;

    saveQualityFilter();
    renderQualityFilter();
  }

  renderQualityFilter();

  function renderSignalHistory() {
    const body = document.getElementById('signal-history-body');
    const evaluatedEl = document.getElementById('signal-evaluated');
    const correctEl = document.getElementById('signal-correct');
    const accuracyEl = document.getElementById('signal-accuracy');

    if (!body || !evaluatedEl || !correctEl || !accuracyEl) return;

    const evaluated = signalData.records.filter(
      x => x.result === 'CORRECT' || x.result === 'INCORRECT'
    );
    const correct = evaluated.filter(x => x.result === 'CORRECT').length;

    evaluatedEl.textContent = String(evaluated.length);
    correctEl.textContent = String(correct);
    accuracyEl.textContent = evaluated.length
      ? (correct / evaluated.length * 100).toFixed(1) + '%'
      : '—';

    const bullish = evaluated.filter(x => x.bias === 'Bullish');
    const bearish = evaluated.filter(x => x.bias === 'Bearish');

    const bullishCorrect = bullish.filter(x => x.result === 'CORRECT').length;
    const bearishCorrect = bearish.filter(x => x.result === 'CORRECT').length;

    const bullishAccuracy = document.getElementById('signal-bullish-accuracy');
    const bearishAccuracy = document.getElementById('signal-bearish-accuracy');
    const bullishCount = document.getElementById('signal-bullish-count');
    const bearishCount = document.getElementById('signal-bearish-count');

    if (bullishAccuracy) {
      bullishAccuracy.textContent = bullish.length
        ? (bullishCorrect / bullish.length * 100).toFixed(1) + '%'
        : '—';
    }

    if (bearishAccuracy) {
      bearishAccuracy.textContent = bearish.length
        ? (bearishCorrect / bearish.length * 100).toFixed(1) + '%'
        : '—';
    }

    if (bullishCount) bullishCount.textContent = bullish.length + ' evaluated';
    if (bearishCount) bearishCount.textContent = bearish.length + ' evaluated';

    body.innerHTML = '';
    const recent = signalData.records.slice(-20).reverse();

    if (!recent.length) {
      body.innerHTML = '<tr><td colspan="5" class="muted">No signals recorded yet.</td></tr>';
      return;
    }

    recent.forEach(item => {
      const tr = document.createElement('tr');
      [
        new Date(item.time).toLocaleTimeString(),
        item.bias,
        Number(item.entry).toFixed(2),
        item.after5 === null ? 'Pending' : Number(item.after5).toFixed(2),
        item.result
      ].forEach(value => {
        const td = document.createElement('td');
        td.textContent = String(value);
        tr.appendChild(td);
      });
      tr.title = 'EMA 9: ' + item.ema9.toFixed(2) +
        ' | EMA 21: ' + item.ema21.toFixed(2) +
        ' | EMA 50: ' + item.ema50.toFixed(2) +
        ' | RSI 14: ' + item.rsi14.toFixed(2);
      body.appendChild(tr);
    });
  }

  function saveSignalHistory() {
    signalData.records = signalData.records.slice(-1000);
    const retainedIds = new Set(signalData.records.map(x => x.id));
    signalData.pending = signalData.pending.filter(x => retainedIds.has(x.id));

    try {
      localStorage.setItem(SIGNAL_HISTORY_KEY, JSON.stringify(signalData));
    } catch (error) {
      console.warn('Could not save signal history:', error);
    }
    renderSignalHistory();
  }

  function trackSignal(snapshot, price) {
    signalData.pending.forEach(pending => {
      pending.ticksRemaining -= 1;

      if (pending.ticksRemaining <= 0) {
        const record = signalData.records.find(x => x.id === pending.id);
        if (!record) return;

        record.after5 = price;

        if (price === record.entry) {
          record.result = 'FLAT';
        } else if (
          (record.bias === 'Bullish' && price > record.entry) ||
          (record.bias === 'Bearish' && price < record.entry)
        ) {
          record.result = 'CORRECT';
        } else {
          record.result = 'INCORRECT';
        }
      }
    });

    signalData.pending = signalData.pending.filter(
      x => x.ticksRemaining > 0
    );

    if (snapshot.bias !== signalData.lastBias) {
      signalData.lastBias = snapshot.bias;

      if (snapshot.bias === 'Bullish' || snapshot.bias === 'Bearish') {
        const item = {
          id: Date.now() + '-' + (++signalSequence),
          time: new Date().toISOString(),
          bias: snapshot.bias,
          entry: price,
          after5: null,
          ticksRemaining: 5,
          result: 'PENDING',
          ema9: snapshot.ema9,
          ema21: snapshot.ema21,
          ema50: snapshot.ema50,
          rsi14: snapshot.rsi14
        };

        signalData.records.push(item);
        signalData.pending.push({ id: item.id, ticksRemaining: 5 });
      }
    }

    saveSignalHistory();
  }

  renderSignalHistory();

  function updateIndicators() {
    const ema9 = ema(9);
    const ema21 = ema(21);
    const ema50 = ema(50);
    const rsi14 = rsi(14);

    const values = [
      ['EMA 9', ema9],
      ['EMA 21', ema21],
      ['EMA 50', ema50],
      ['RSI 14', rsi14]
    ];

    indicators.innerHTML = '';

    values.forEach(([name, value]) => {
      const item = document.createElement('div');
      item.className = 'indicator';

      const formatted = value === null
        ? 'Collecting ticks'
        : value.toFixed(2);

      item.textContent = name + ': ' + formatted;
      indicators.appendChild(item);
    });

    const biasEl = document.getElementById('signal-bias');
    const strengthEl = document.getElementById('signal-strength');
    const rsiEl = document.getElementById('signal-rsi');
    const explanationEl = document.getElementById('signal-explanation');

    if (!biasEl || !strengthEl || !rsiEl || !explanationEl) return;

    if (ema9 === null || ema21 === null ||
        ema50 === null || rsi14 === null) {
      biasEl.textContent = 'Collecting data';
      strengthEl.textContent = '—';
      rsiEl.textContent = 'Waiting';
      explanationEl.textContent =
        'Waiting for at least 50 market ticks before calculating the complete signal.';
      return null;
    }

    const bullish = ema9 > ema21 && ema21 > ema50;
    const bearish = ema9 < ema21 && ema21 < ema50;

    const bias = bullish ? 'Bullish' : bearish ? 'Bearish' : 'Neutral';

    const rsiCondition = rsi14 >= 70
      ? 'Overbought'
      : rsi14 <= 30
        ? 'Oversold'
        : rsi14 >= 50
          ? 'Positive'
          : 'Negative';

    let strength = 'Weak / Neutral';

    if (bullish && rsi14 > 50) {
      strength = rsi14 >= 70 ? 'Moderate' : 'Strong';
    } else if (bearish && rsi14 < 50) {
      strength = rsi14 <= 30 ? 'Moderate' : 'Strong';
    } else if (bullish || bearish) {
      strength = 'Moderate';
    }

    biasEl.textContent = bias;
    strengthEl.textContent = strength;
    rsiEl.textContent = rsiCondition;

    explanationEl.textContent =
      'EMA 9: ' + ema9.toFixed(2) +
      ' · EMA 21: ' + ema21.toFixed(2) +
      ' · EMA 50: ' + ema50.toFixed(2) +
      ' · RSI 14: ' + rsi14.toFixed(2) +
      '. These are indicative tick-based readings, not trade recommendations.';

    return { bias, ema9, ema21, ema50, rsi14 };
  }

  function drawChart() {
    if (!svg || ticks.length < 2) return;

    svg.innerHTML = '';

    const grid = document.createElementNS(ns, 'g');
    grid.setAttribute('stroke', '#263650');
    grid.setAttribute('stroke-width', '1');

    [55, 110, 165, 220].forEach(y => {
      const line = document.createElementNS(ns, 'path');
      line.setAttribute('d', `M0 ${y}H700`);
      grid.appendChild(line);
    });

    svg.appendChild(grid);

    const min = Math.min(...ticks);
    const max = Math.max(...ticks);
    const range = max - min || 1;

    const points = ticks.map((price, index) => {
      const x = index * 700 / (ticks.length - 1);
      const y = 250 - ((price - min) / range) * 220;
      return `${x},${y}`;
    }).join(' ');

    const line = document.createElementNS(ns, 'polyline');
    line.setAttribute('points', points);
    line.setAttribute('fill', 'none');
    line.setAttribute('stroke', '#39d5a5');
    line.setAttribute('stroke-width', '2');
    line.setAttribute('stroke-linejoin', 'round');

    svg.appendChild(line);
  }


  // Read-only Market Watch. The R_100 analysis engine remains isolated.
  let marketWatchSymbols = ['R_100', 'R_75', 'R_50', 'R_25', 'R_10'];
  let marketWatchLiveSymbols = [];
  const marketWatchInstruments = Object.create(null);
  const marketWatchBaseline = Object.create(null);
  const marketWatchPrevious = Object.create(null);
  const marketWatchSeen = Object.create(null);
  const MARKET_WATCH_REQUEST_ID = 9701;

  function renderMarketWatch(instruments) {
    const list = document.getElementById('market-watch-list');
    if (!list) return;

    const fragment = document.createDocumentFragment();

    instruments.forEach(instrument => {
      const symbol = String(instrument.underlying_symbol || '');
      const name = String(instrument.underlying_symbol_name || symbol);
      if (!symbol || !/^[A-Za-z0-9_]+$/.test(symbol)) return;

      marketWatchInstruments[symbol] = instrument;

      const row = document.createElement('div');
      row.className = 'market-row';
      row.dataset.marketSymbol = symbol;

      const info = document.createElement('span');
      info.className = 'market-info';

      const nameEl = document.createElement('span');
      nameEl.className = 'market-name';
      nameEl.textContent = name;

      const symbolEl = document.createElement('span');
      symbolEl.className = 'muted';
      symbolEl.textContent = symbol;

      info.append(nameEl, symbolEl);

      const quote = document.createElement('span');
      quote.className = 'market-quote';

      const price = document.createElement('strong');
      price.className = 'market-price';
      price.id = 'market-price-' + symbol;
      price.textContent = '—';

      const meta = document.createElement('span');
      meta.className = 'market-meta';

      const change = document.createElement('span');
      change.id = 'market-change-' + symbol;

      const updated = document.createElement('time');
      updated.id = 'market-updated-' + symbol;

      const isOpen = Number(instrument.exchange_is_open) === 1;
      const isSuspended = Number(instrument.is_trading_suspended) === 1;

      change.textContent = isSuspended ? 'Suspended' :
        (isOpen ? 'Awaiting feed' : 'Market closed');
      updated.textContent = '—';

      meta.append(change, updated);
      quote.append(price, meta);
      row.append(info, quote);

      if (!isOpen || isSuspended) {
        row.classList.add('market-flat');
        row.title = isSuspended ? 'Trading is suspended' : 'Market is currently closed';
      }

      fragment.appendChild(row);
    });

    list.replaceChildren(fragment);
  }

  function handleActiveSymbols(response) {
    const instruments = (response.active_symbols || [])
      .filter(item => item.market === 'synthetic_index')
      .sort((a, b) =>
        String(a.underlying_symbol_name || '').localeCompare(
          String(b.underlying_symbol_name || '')
        )
      );

    if (!instruments.length) {
      const status = document.getElementById('market-watch-status');
      if (status) status.textContent = 'No synthetic markets returned';
      return;
    }

    marketWatchSymbols = instruments.map(item => item.underlying_symbol);
    marketWatchLiveSymbols = instruments
      .filter(item =>
        Number(item.exchange_is_open) === 1 &&
        Number(item.is_trading_suspended) !== 1
      )
      .map(item => item.underlying_symbol);

    renderMarketWatch(instruments);

    const status = document.getElementById('market-watch-status');
    if (status) {
      status.textContent = '0/' + marketWatchLiveSymbols.length + ' live · ' +
        instruments.length + ' synthetic markets';
    }

    // Subscribe only to markets Deriv currently reports as open and tradable.
    marketWatchLiveSymbols
      .filter(symbol => symbol !== SYMBOL)
      .forEach(symbol => {
        if (socket && socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ ticks: symbol, subscribe: 1 }));
        }
      });
  }

  function updateMarketWatchTick(tick) {
    const symbol = String(tick.symbol || '');
    if (!marketWatchSymbols.includes(symbol)) return;

    const price = Number(tick.quote);
    if (!Number.isFinite(price)) return;

    const instrument = marketWatchInstruments[symbol] || {};
    const tickPrecision = Number(tick.pip_size);
    const instrumentPip = Number(instrument.pip_size);
    const precision = Number.isInteger(tickPrecision) &&
      tickPrecision >= 0 && tickPrecision <= 10
      ? tickPrecision
      : (instrumentPip > 0
          ? Math.max(0, Math.min(10, Math.round(-Math.log10(instrumentPip))))
          : 2);

    const row = document.querySelector(
      '#markets [data-market-symbol="' + symbol + '"]'
    );
    const priceEl = document.getElementById('market-price-' + symbol);
    const changeEl = document.getElementById('market-change-' + symbol);
    const updatedEl = document.getElementById('market-updated-' + symbol);

    if (!row || !priceEl || !changeEl || !updatedEl) return;

    if (marketWatchBaseline[symbol] === undefined) {
      marketWatchBaseline[symbol] = price;
    }

    const previous = marketWatchPrevious[symbol];
    const baseline = marketWatchBaseline[symbol];
    const change = baseline === 0 ? 0 : ((price - baseline) / baseline) * 100;

    priceEl.textContent = price.toFixed(precision);
    changeEl.textContent = (change > 0 ? '+' : '') + change.toFixed(3) + '%';

    row.classList.remove('market-up', 'market-down', 'market-flat');
    if (previous === undefined || price === previous) {
      row.classList.add('market-flat');
    } else if (price > previous) {
      row.classList.add('market-up');
    } else {
      row.classList.add('market-down');
    }

    marketWatchPrevious[symbol] = price;
    marketWatchSeen[symbol] = true;

    const epoch = Number(tick.epoch);
    updatedEl.textContent = Number.isFinite(epoch) && epoch > 0
      ? new Date(epoch * 1000).toLocaleTimeString()
      : new Date().toLocaleTimeString();

    const watchStatus = document.getElementById('market-watch-status');
    if (watchStatus) {
      const count = marketWatchLiveSymbols.filter(item => marketWatchSeen[item]).length;
      watchStatus.textContent = count + '/' + marketWatchLiveSymbols.length +
        ' live · ' + marketWatchSymbols.length + ' synthetic markets';
    }
  }

  function connect() {
    clearTimeout(reconnectTimer);
    setStatus('Connecting to Deriv...');

    try {
      socket = new WebSocket(ENDPOINT);
    } catch (error) {
      setStatus('WebSocket connection failed');
      reconnectTimer = setTimeout(connect, 5000);
      return;
    }

    socket.onopen = () => {
      setStatus('Connected. Subscribing to ' + SYMBOL + '...');
      socket.send(JSON.stringify({
        ticks: SYMBOL,
        subscribe: 1
      }));

      const watchStatus = document.getElementById('market-watch-status');
      if (watchStatus) watchStatus.textContent = 'Discovering synthetic markets...';

      socket.send(JSON.stringify({
        active_symbols: 'brief',
        req_id: MARKET_WATCH_REQUEST_ID
      }));

      requestCandleData();
      requestConsensusData();
    };

    socket.onmessage = event => {
      let response;

      try {
        response = JSON.parse(event.data);
      } catch {
        return;
      }

      if (response.req_id === MARKET_WATCH_REQUEST_ID &&
          response.msg_type === 'active_symbols') {
        handleActiveSymbols(response);
        return;
      }

      if (response.msg_type === 'candles' &&
          handleConsensusCandles(response)) return;

      if (response.msg_type === 'ohlc' &&
          handleConsensusOhlc(response)) return;

      if (response.error) {
        if (response.req_id === activeCandleRequestId) {
          if (candleStatus) {
            candleStatus.textContent =
              'Candle feed error: ' + response.error.message;
          }
        } else {
          setStatus('Deriv feed error: ' + response.error.message);
        }
        return;
      }

      if (response.msg_type === 'ohlc' && response.ohlc) {
        if (response.req_id && response.req_id !== activeCandleRequestId &&
            (!response.subscription || response.subscription.id !== candleSubscriptionId)) {
          return;
        }
        const ohlc = response.ohlc;
        const candle = {
          epoch: Number(ohlc.open_time),
          open: Number(ohlc.open),
          high: Number(ohlc.high),
          low: Number(ohlc.low),
          close: Number(ohlc.close)
        };
        if (
          Number.isFinite(candle.epoch) &&
          Number.isFinite(candle.open) &&
          Number.isFinite(candle.high) &&
          Number.isFinite(candle.low) &&
          Number.isFinite(candle.close)
        ) {
          const merged = new Map(candleSeries.map(item => [item.epoch, item]));
          merged.set(candle.epoch, candle);
          candleSeries = Array.from(merged.values())
            .sort((a, b) => a.epoch - b.epoch)
            .slice(-100);
          renderCandleAnalysis();
        }
        return;
      }

      if (response.msg_type === 'candles' &&
          Array.isArray(response.candles)) {

        if (response.req_id &&
            response.req_id !== activeCandleRequestId) return;

        if (response.subscription && response.subscription.id) {
          candleSubscriptionId = response.subscription.id;
        }

        const merged = new Map(
          candleSeries.map(item => [item.epoch, item])
        );

        response.candles.forEach(item => {
          const candle = {
            epoch: Number(item.epoch),
            open: Number(item.open),
            high: Number(item.high),
            low: Number(item.low),
            close: Number(item.close)
          };

          if (
            Number.isFinite(candle.epoch) &&
            Number.isFinite(candle.open) &&
            Number.isFinite(candle.high) &&
            Number.isFinite(candle.low) &&
            Number.isFinite(candle.close)
          ) {
            merged.set(candle.epoch, candle);
          }
        });

        candleSeries = Array.from(merged.values())
          .sort((a, b) => a.epoch - b.epoch)
          .slice(-100);

        renderCandleAnalysis();
        return;
      }

      if (response.msg_type !== 'tick' || !response.tick) return;

      updateMarketWatchTick(response.tick);

      // Only R_100 is used by the chart, indicators and signal engine.
      if (response.tick.symbol !== SYMBOL) return;

      const tick = response.tick;
      const price = Number(tick.quote);

      if (!Number.isFinite(price)) return;

      if (tick.epoch && tick.epoch === lastEpoch) return;
      lastEpoch = tick.epoch || 0;

      prices.push(price);
      ticks.push(price);

      if (prices.length > 500) prices.shift();
      if (ticks.length > 100) ticks.shift();

      quote.textContent = price.toFixed(
        Number(tick.pip_size || 2)
      );

      if (label) {
        label.textContent = 'Live Volatility 100 price · ' +
          new Date((tick.epoch || Date.now() / 1000) * 1000)
            .toLocaleTimeString();
      }

      setStatus('LIVE · ' + SYMBOL);
      const headerStatus = document.getElementById('chart-feed-header-status');
      if (headerStatus) {
        headerStatus.textContent = 'LIVE · ' + SYMBOL + ' · ' + prices.length + ' ticks';
      }
      const signalSnapshot = updateIndicators();
      if (signalSnapshot) {
        trackSignal(signalSnapshot, price);
        trackQualityFilter(signalSnapshot, price);
      }
      drawChart();
    };

    socket.onerror = () => {
      setStatus('Market feed connection error');
    };

    socket.onclose = () => {
      candleSubscriptionId = null;
      setStatus('Disconnected. Reconnecting...');
      reconnectTimer = setTimeout(connect, 5000);
    };
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && (!socket || socket.readyState > 1)) {
      connect();
    }
  });

  updateIndicators();
  connect();
})();
