(() => {
  const POLL_INTERVAL_MS = 5000;

  const els = {
    kpiBalance: document.getElementById('kpi-balance'),
    kpiBalanceNote: document.getElementById('kpi-balance-note'),
    kpiDailyPnl: document.getElementById('kpi-daily-pnl'),
    kpiDailyPnlNote: document.getElementById('kpi-daily-pnl-note'),
    kpiTotalTrades: document.getElementById('kpi-total-trades'),
    kpiTotalTradesNote: document.getElementById('kpi-total-trades-note'),
    kpiWinRate: document.getElementById('kpi-win-rate'),
    kpiWinRateNote: document.getElementById('kpi-win-rate-note'),

    statPurchased: document.getElementById('stat-purchased'),
    statOpen: document.getElementById('stat-open'),
    statSettled: document.getElementById('stat-settled'),
    statTotalPnl: document.getElementById('stat-total-pnl'),
    historyFooter: document.getElementById('history-ledger-summary'),

    openTradesBody: document.getElementById('open-trades-body'),
    tradeLedgerBody: document.getElementById('trade-ledger-body'),
    tradeLedgerCount: document.getElementById('trade-ledger-count'),

    riskStatusBanner: document.getElementById('risk-engine-status'),
    riskDailyLossUsed: document.getElementById('risk-daily-loss-used'),
    riskDailyTradesUsed: document.getElementById('risk-daily-trades-used'),
    riskOpenUsed: document.getElementById('risk-open-used'),
    riskConsecLosses: document.getElementById('risk-consec-losses'),
    riskForm: document.getElementById('risk-limits-form'),
    riskMessage: document.getElementById('risk-engine-message'),
    riskSaveBtn: document.getElementById('risk-save-btn'),

    emergencyBtn: document.getElementById('bot-emergency-stop'),
    emergencyResetBtn: document.getElementById('bot-emergency-reset'),
    emergencyBanner: document.getElementById('bot-emergency-banner'),
    botsList: document.getElementById('bots-strategy-list'),
    botsMessage: document.getElementById('bots-status-message'),
    topPill: document.getElementById('top-env-pill')
  };

  let connected = false;
  let pollTimer = null;
  let riskFormLoaded = false;

  function formatMoney(value, currency = 'USD', signed = false) {
    if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
    const n = Number(value);
    const prefix = signed && n > 0 ? '+' : signed && n < 0 ? '-' : '';
    const abs = Math.abs(n).toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
    return `${prefix}${abs} ${currency}`;
  }

  function renderKpis(data) {
    const currency = (data.account && data.account.currency) || 'USD';
    const m = data.metrics || {};

    if (els.kpiBalance && data.account && data.account.balance !== null) {
      els.kpiBalance.textContent = formatMoney(data.account.balance, currency);
    }
    if (els.kpiBalanceNote && data.account) {
      els.kpiBalanceNote.textContent = `Demo ${data.account.accountId} · Active`;
    }

    if (els.kpiDailyPnl) {
      els.kpiDailyPnl.textContent = formatMoney(m.dailyProfit || 0, currency, true);
      els.kpiDailyPnl.style.color = (m.dailyProfit || 0) > 0
        ? 'var(--green)'
        : (m.dailyProfit || 0) < 0 ? 'var(--red)' : 'var(--text)';
    }
    if (els.kpiDailyPnlNote) {
      els.kpiDailyPnlNote.textContent = `Total P/L: ${formatMoney(m.totalProfit || 0, currency, true)}`;
    }

    if (els.kpiTotalTrades) {
      els.kpiTotalTrades.textContent = String(m.purchasedCount || 0);
    }
    if (els.kpiTotalTradesNote) {
      els.kpiTotalTradesNote.textContent =
        `Open: ${m.openCount || 0} · Settled: ${m.settledCount || 0} · Today: ${m.dailyTradeCount || 0}`;
    }

    if (els.kpiWinRate) {
      els.kpiWinRate.textContent = m.winRate === null || m.winRate === undefined
        ? '—'
        : `${Number(m.winRate).toFixed(1)}%`;
    }
    if (els.kpiWinRateNote) {
      els.kpiWinRateNote.textContent =
        `Wins: ${m.winningCount || 0} · Losses: ${m.losingCount || 0}`;
    }

    if (els.statPurchased) els.statPurchased.textContent = String(m.purchasedCount || 0);
    if (els.statOpen) els.statOpen.textContent = String(m.openCount || 0);
    if (els.statSettled) els.statSettled.textContent = String(m.settledCount || 0);
    if (els.statTotalPnl) els.statTotalPnl.textContent = formatMoney(m.totalProfit || 0, currency, true);

    const runningBots = (data.bots || []).filter(b => b.status === 'running').length;
    if (els.historyFooter) {
      els.historyFooter.textContent =
        `Purchased contracts: ${m.purchasedCount || 0} · Open: ${m.openCount || 0} · Settled: ${m.settledCount || 0} · Running Demo bots: ${runningBots}`;
    }

    if (els.topPill) {
      if (data.risk && data.risk.settings && data.risk.settings.emergencyStop) {
        els.topPill.textContent = '● EMERGENCY STOP ACTIVE';
        els.topPill.style.color = 'var(--red)';
        els.topPill.style.borderColor = '#7d3440';
      } else if (runningBots > 0) {
        els.topPill.textContent = `● DEMO LIVE · ${runningBots} BOT${runningBots > 1 ? 'S' : ''} RUNNING`;
        els.topPill.style.color = 'var(--green)';
        els.topPill.style.borderColor = '#315c50';
      } else {
        els.topPill.textContent = '● DEMO CONNECTED';
        els.topPill.style.color = 'var(--green)';
        els.topPill.style.borderColor = '#315c50';
      }
    }
  }

  function renderRiskPanel(data) {
    const risk = data.risk;
    if (!risk || !risk.settings) return;
    const s = risk.settings;
    const m = risk.metrics || {};
    const currency = (data.account && data.account.currency) || 'USD';

    if (els.riskDailyLossUsed) {
      els.riskDailyLossUsed.textContent =
        `${formatMoney(m.dailyNetLoss || 0, currency)} / ${formatMoney(s.maxDailyLoss, currency)}`;
    }
    if (els.riskDailyTradesUsed) {
      els.riskDailyTradesUsed.textContent = `${m.dailyTradeCount || 0} / ${s.maxDailyTrades}`;
    }
    if (els.riskOpenUsed) {
      els.riskOpenUsed.textContent = `${m.openCount || 0} / ${s.maxConcurrentOpen}`;
    }
    if (els.riskConsecLosses) {
      els.riskConsecLosses.textContent = `${m.consecutiveLosses || 0} / ${s.maxConsecutiveLosses}`;
    }

    if (els.riskStatusBanner) {
      els.riskStatusBanner.textContent = risk.canTrade
        ? 'Risk engine active: Demo account is within all server-enforced limits.'
        : `Trading blocked (${risk.blockingCode}): ${risk.blockingReason}`;
      els.riskStatusBanner.style.color = risk.canTrade ? 'var(--green)' : 'var(--red)';
    }

    if (els.emergencyBanner) {
      els.emergencyBanner.hidden = !s.emergencyStop;
      if (s.emergencyStop) {
        els.emergencyBanner.textContent =
          `EMERGENCY STOP ACTIVE: ${s.emergencyStopReason || 'All Demo trading and bots are halted.'}`;
      }
    }
    if (els.emergencyResetBtn) {
      els.emergencyResetBtn.hidden = !s.emergencyStop;
    }

    if (!riskFormLoaded && els.riskForm) {
      const map = {
        'rl-max-stake': s.maxStake,
        'rl-max-daily-loss': s.maxDailyLoss,
        'rl-max-daily-trades': s.maxDailyTrades,
        'rl-max-concurrent': s.maxConcurrentOpen,
        'rl-max-consec': s.maxConsecutiveLosses,
        'rl-min-balance': s.minAccountBalance
      };
      Object.entries(map).forEach(([id, val]) => {
        const input = document.getElementById(id);
        if (input) input.value = String(val);
      });
      riskFormLoaded = true;
    }
  }

  function renderTrades(data) {
    const currency = (data.account && data.account.currency) || 'USD';
    const openTrades = data.openTrades || [];
    const recentTrades = data.recentTrades || [];

    if (els.openTradesBody) {
      els.openTradesBody.replaceChildren();
      if (!openTrades.length) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 7;
        td.className = 'muted';
        td.textContent = 'No open or pending Demo contracts.';
        tr.appendChild(td);
        els.openTradesBody.appendChild(tr);
      } else {
        openTrades.forEach(t => {
          const tr = document.createElement('tr');
          const cells = [
            new Date(t.createdAt).toLocaleTimeString(),
            t.executionSource === 'bot' ? (t.strategyKey || 'bot') : 'Manual',
            t.market,
            t.direction,
            formatMoney(t.actualPurchasePrice ?? t.stake, t.currency || currency),
            t.contractId || 'Reconciling...',
            String(t.outcome || t.tradeStatus).toUpperCase()
          ];
          cells.forEach(val => {
            const td = document.createElement('td');
            td.textContent = val;
            tr.appendChild(td);
          });
          const actionTd = document.createElement('td');
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'field';
          btn.style.width = 'auto';
          btn.style.marginTop = '0';
          btn.style.padding = '5px 10px';
          btn.textContent = 'Reconcile';
          btn.addEventListener('click', () => reconcileTrade(t.requestId, btn));
          actionTd.appendChild(btn);
          tr.appendChild(actionTd);
          els.openTradesBody.appendChild(tr);
        });
      }
    }

    if (els.tradeLedgerCount) {
      els.tradeLedgerCount.textContent = `${recentTrades.length} recorded Demo trade${recentTrades.length === 1 ? '' : 's'}`;
    }

    if (els.tradeLedgerBody) {
      els.tradeLedgerBody.replaceChildren();
      if (!recentTrades.length) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 9;
        td.className = 'muted';
        td.textContent = 'No Demo trades executed yet.';
        tr.appendChild(td);
        els.tradeLedgerBody.appendChild(tr);
      } else {
        recentTrades.forEach(t => {
          const tr = document.createElement('tr');
          const profitText = t.profit !== null && t.profit !== undefined
            ? formatMoney(t.profit, t.currency || currency, true)
            : '—';
          const values = [
            new Date(t.createdAt).toLocaleString(),
            t.executionSource === 'bot' ? (t.strategyKey || 'Bot') : 'Manual',
            t.market,
            t.direction + (t.barrier ? ` (${t.barrier})` : ''),
            formatMoney(t.actualPurchasePrice ?? t.stake, t.currency || currency),
            t.potentialPayout ? formatMoney(t.potentialPayout, t.currency || currency) : '—',
            profitText,
            t.contractId || '—',
            String(t.outcome || t.tradeStatus).toUpperCase() + (t.errorMessage ? ` · ${t.errorMessage}` : '')
          ];
          values.forEach((val, idx) => {
            const td = document.createElement('td');
            td.textContent = val;
            if (idx === 6 && t.profit !== null) {
              td.style.color = t.profit > 0 ? 'var(--green)' : t.profit < 0 ? 'var(--red)' : 'var(--muted)';
              td.style.fontWeight = '700';
            }
            tr.appendChild(td);
          });
          els.tradeLedgerBody.appendChild(tr);
        });
      }
    }
  }

  function renderBots(data) {
    if (!els.botsList) return;
    const bots = data.bots || [];
    const currency = (data.account && data.account.currency) || 'USD';
    const emergencyActive = Boolean(data.risk && data.risk.settings && data.risk.settings.emergencyStop);
    const botsAllowed = Boolean(data.botTradingEnabled) && !emergencyActive;

    // Preserve focus if user is actively editing a bot input
    if (els.botsList.contains(document.activeElement) &&
        ['INPUT', 'SELECT'].includes(document.activeElement.tagName)) {
      return;
    }

    els.botsList.replaceChildren();

    bots.forEach(bot => {
      const card = document.createElement('div');
      card.className = 'card';
      card.style.marginTop = '12px';
      card.style.padding = '14px';

      const header = document.createElement('div');
      header.className = 'section-heading';
      header.style.marginBottom = '8px';

      const title = document.createElement('strong');
      title.textContent = bot.displayName;

      const statusBadge = document.createElement('span');
      statusBadge.className = 'bot-status';
      statusBadge.textContent = bot.status.toUpperCase();
      statusBadge.style.color = bot.status === 'running'
        ? 'var(--green)'
        : bot.status === 'error' ? 'var(--red)' : '#f3c66d';
      statusBadge.style.fontWeight = '700';

      header.append(title, statusBadge);
      card.appendChild(header);

      const ds = bot.dailyStats || {};
      const statsLine = document.createElement('p');
      statsLine.className = 'small';
      statsLine.style.margin = '4px 0 10px';
      statsLine.textContent =
        `Market: ${bot.market} · ${bot.durationTicks} ticks · Today: ${ds.dailyTradeCount || 0} trades · ` +
        `Wins: ${ds.winningCount || 0} / Losses: ${ds.losingCount || 0} · ` +
        `Daily P/L: ${formatMoney(ds.dailyProfit || 0, currency, true)}`;
      card.appendChild(statsLine);

      const controlsRow = document.createElement('div');
      controlsRow.style.display = 'grid';
      controlsRow.style.gridTemplateColumns = 'repeat(auto-fit, minmax(105px, 1fr))';
      controlsRow.style.gap = '8px';

      const makeField = (labelText, value, attrs) => {
        const wrap = document.createElement('div');
        const lbl = document.createElement('label');
        lbl.textContent = labelText;
        const inp = document.createElement('input');
        inp.className = 'field';
        inp.style.marginTop = '4px';
        inp.style.padding = '7px 8px';
        Object.entries(attrs).forEach(([k, v]) => { inp[k] = v; });
        inp.value = String(value);
        wrap.append(lbl, inp);
        return { wrap, inp };
      };

      const stakeField = makeField('Stake (USD)', bot.stake, { type: 'number', min: '0.35', max: '100', step: '0.05' });
      const lossField = makeField('Daily Loss Cap', bot.maxDailyLoss, { type: 'number', min: '0.35', max: '1000', step: '0.5' });
      const tradesField = makeField('Max Trades/Day', bot.maxDailyTrades, { type: 'number', min: '1', max: '200', step: '1' });
      const cooldownField = makeField('Cooldown (s)', bot.cooldownSeconds, { type: 'number', min: '5', max: '3600', step: '1' });

      controlsRow.append(stakeField.wrap, lossField.wrap, tradesField.wrap, cooldownField.wrap);
      card.appendChild(controlsRow);

      const btnRow = document.createElement('div');
      btnRow.style.display = 'flex';
      btnRow.style.gap = '8px';
      btnRow.style.flexWrap = 'wrap';
      btnRow.style.marginTop = '10px';

      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'field';
      saveBtn.style.width = 'auto';
      saveBtn.style.marginTop = '0';
      saveBtn.textContent = 'Save Config';
      saveBtn.addEventListener('click', () => saveBotConfig(bot.strategyKey, {
        stake: Number(stakeField.inp.value),
        maxDailyLoss: Number(lossField.inp.value),
        maxDailyTrades: Number(tradesField.inp.value),
        cooldownSeconds: Number(cooldownField.inp.value)
      }, saveBtn));

      const startBtn = document.createElement('button');
      startBtn.type = 'button';
      startBtn.className = 'trade-btn rise';
      startBtn.style.padding = '8px 14px';
      startBtn.textContent = 'Start Demo Bot';
      startBtn.disabled = bot.status === 'running' || !botsAllowed;
      startBtn.addEventListener('click', () => toggleBot(bot.strategyKey, 'start', startBtn));

      const stopBtn = document.createElement('button');
      stopBtn.type = 'button';
      stopBtn.className = 'trade-btn fall';
      stopBtn.style.padding = '8px 14px';
      stopBtn.textContent = 'Stop';
      stopBtn.disabled = bot.status !== 'running';
      stopBtn.addEventListener('click', () => toggleBot(bot.strategyKey, 'stop', stopBtn));

      btnRow.append(saveBtn, startBtn, stopBtn);
      card.appendChild(btnRow);

      if (bot.lastEvaluation || bot.stopReason || bot.lastError) {
        const info = document.createElement('p');
        info.className = 'small';
        info.style.marginTop = '8px';
        if (bot.lastError) {
          info.style.color = 'var(--red)';
          info.textContent = `Last error: ${bot.lastError}`;
        } else if (bot.status === 'running' && bot.lastEvaluation) {
          info.textContent = `Engine: ${bot.lastEvaluation}`;
        } else if (bot.stopReason) {
          info.textContent = `Status note: ${bot.stopReason}`;
        }
        card.appendChild(info);
      }

      els.botsList.appendChild(card);
    });
  }

  async function saveBotConfig(strategyKey, payload, btn) {
    btn.disabled = true;
    try {
      const res = await fetch(`/api/demo/bots/${encodeURIComponent(strategyKey)}/config`, {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Could not save bot config.');
      if (els.botsMessage) els.botsMessage.textContent = `Saved configuration for ${data.bot.displayName}.`;
      await loadDashboard(false);
    } catch (err) {
      if (els.botsMessage) els.botsMessage.textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  }

  async function toggleBot(strategyKey, action, btn) {
    btn.disabled = true;
    try {
      const res = await fetch(`/api/demo/bots/${encodeURIComponent(strategyKey)}/${action}`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || `Could not ${action} bot.`);
      if (els.botsMessage) {
        els.botsMessage.textContent = action === 'start'
          ? `${data.bot.displayName} is now RUNNING on Deriv Demo.`
          : `${data.bot.displayName} has been STOPPED.`;
      }
      await loadDashboard(true);
    } catch (err) {
      if (els.botsMessage) els.botsMessage.textContent = err.message;
      await loadDashboard(false);
    }
  }

  async function reconcileTrade(requestId, btn) {
    btn.disabled = true;
    btn.textContent = 'Checking...';
    try {
      await fetch(`/api/demo/trades/${encodeURIComponent(requestId)}/reconcile`, {
        method: 'POST',
        credentials: 'same-origin'
      });
      await loadDashboard(true);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Reconcile';
    }
  }

  async function loadDashboard(refreshAccount = false) {
    if (!connected) return;
    try {
      const res = await fetch('/api/demo/dashboard' + (refreshAccount ? '?refresh=1' : ''), {
        credentials: 'same-origin',
        cache: 'no-store'
      });
      if (res.status === 401) {
        connected = false;
        stopPolling();
        return;
      }
      const data = await res.json();
      if (!res.ok || !data.ok) return;

      renderKpis(data);
      renderRiskPanel(data);
      renderTrades(data);
      renderBots(data);
    } catch {
      // Transient polling errors are retried automatically on next interval
    }
  }

  function startPolling() {
    stopPolling();
    pollTimer = setInterval(() => {
      if (!document.hidden && connected) {
        loadDashboard(false);
      }
    }, POLL_INTERVAL_MS);
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  if (els.riskForm) {
    els.riskForm.addEventListener('submit', async event => {
      event.preventDefault();
      if (!connected) return;
      if (els.riskSaveBtn) els.riskSaveBtn.disabled = true;
      try {
        const payload = {
          maxStake: Number(document.getElementById('rl-max-stake').value),
          maxDailyLoss: Number(document.getElementById('rl-max-daily-loss').value),
          maxDailyTrades: Number(document.getElementById('rl-max-daily-trades').value),
          maxConcurrentOpen: Number(document.getElementById('rl-max-concurrent').value),
          maxConsecutiveLosses: Number(document.getElementById('rl-max-consec').value),
          minAccountBalance: Number(document.getElementById('rl-min-balance').value)
        };
        const res = await fetch('/api/demo/risk', {
          method: 'PUT',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || 'Could not save risk limits.');
        if (els.riskMessage) els.riskMessage.textContent = 'Server-side risk limits saved.';
        await loadDashboard(false);
      } catch (err) {
        if (els.riskMessage) els.riskMessage.textContent = err.message;
      } finally {
        if (els.riskSaveBtn) els.riskSaveBtn.disabled = false;
      }
    });
  }

  if (els.emergencyBtn) {
    els.emergencyBtn.addEventListener('click', async () => {
      if (!connected) return;
      els.emergencyBtn.disabled = true;
      try {
        const res = await fetch('/api/demo/emergency-stop', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reason: 'Manual emergency stop pressed in dashboard.' })
        });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || 'Emergency stop failed.');
        if (els.botsMessage) {
          els.botsMessage.textContent = 'EMERGENCY STOP ACTIVATED. All Demo bots have been halted.';
        }
        await loadDashboard(true);
      } catch (err) {
        if (els.botsMessage) els.botsMessage.textContent = err.message;
      } finally {
        els.emergencyBtn.disabled = false;
      }
    });
  }

  if (els.emergencyResetBtn) {
    els.emergencyResetBtn.addEventListener('click', async () => {
      if (!connected) return;
      els.emergencyResetBtn.disabled = true;
      try {
        const res = await fetch('/api/demo/emergency-stop/reset', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({})
        });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || 'Could not clear emergency stop.');
        if (els.botsMessage) {
          els.botsMessage.textContent = 'Emergency stop cleared. Bots remain stopped until you start them.';
        }
        await loadDashboard(false);
      } catch (err) {
        if (els.botsMessage) els.botsMessage.textContent = err.message;
      } finally {
        els.emergencyResetBtn.disabled = false;
      }
    });
  }

  window.addEventListener('framaks:account-loaded', event => {
    const detail = event.detail || {};
    connected = Boolean(detail.connected && detail.hasDemo);
    riskFormLoaded = false;
    if (connected) {
      loadDashboard(true);
      startPolling();
    } else {
      stopPolling();
    }
  });

  window.addEventListener('framaks:trade-updated', () => {
    loadDashboard(true);
  });
})();
