(() => {
  const accountEl = document.getElementById('deriv-account-select');
  const marketEl = document.getElementById('trade-market');
  const contractEl = document.getElementById('trade-contract');
  const stakeEl = document.getElementById('trade-stake');
  const barrierEl = document.getElementById('trade-barrier');
  const barrierControl = document.getElementById('trade-barrier-control');
  const messageEl = document.getElementById('trade-message');
  const riseBtn = document.getElementById('trade-rise');
  const fallBtn = document.getElementById('trade-fall');
  const buyDemoBtn = document.getElementById('trade-buy-demo');
  const executionMessageEl = document.getElementById('trade-execution-message');

  if (!accountEl || !marketEl || !contractEl || !stakeEl ||
      !messageEl || !riseBtn || !fallBtn || !barrierEl || !barrierControl ||
      !buyDemoBtn || !executionMessageEl) {
    console.error('FRAMAKS Trading: Required trading elements are missing.');
    return;
  }

  // Market Watch selection: only verified Manual Trading markets are selectable.
  const marketWatchEl = document.getElementById('markets');

  if (marketWatchEl) {
    function selectWatchMarket(row) {
      const symbol = row.dataset.marketSymbol;
      const supported = [...marketEl.options].some(
        option => option.value === symbol
      );

      if (!supported) return;

      marketEl.value = symbol;
      currentProposal = null;
      quoteEl.textContent = 'No price quote requested yet.';
      updateContractControls();
      refreshBuyButtonState();

      marketWatchEl.querySelectorAll('[data-market-symbol]').forEach(item => {
        const selected = item === row;
        item.classList.toggle('market-selected', selected);
        if (item.getAttribute('role') === 'button') {
          item.setAttribute('aria-pressed', String(selected));
        }
      });

      const tradeSection = document.getElementById('trade');
      if (tradeSection) {
        tradeSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }

      marketEl.focus({ preventScroll: true });
    }

    function prepareMarketWatchRows() {
      marketWatchEl.querySelectorAll('[data-market-symbol]').forEach(row => {
        const supported = [...marketEl.options].some(
          option => option.value === row.dataset.marketSymbol
        );

        if (!supported) {
          row.removeAttribute('role');
          row.removeAttribute('tabindex');
          row.removeAttribute('aria-pressed');
          row.title = 'Market data only; not enabled for Manual Trading.';
          return;
        }

        row.setAttribute('role', 'button');
        row.setAttribute('tabindex', '0');
        row.setAttribute('aria-pressed',
          String(row.dataset.marketSymbol === marketEl.value));
        row.classList.toggle(
          'market-selected',
          row.dataset.marketSymbol === marketEl.value
        );
      });
    }

    marketWatchEl.addEventListener('click', event => {
      const row = event.target.closest('[data-market-symbol]');
      if (row && marketWatchEl.contains(row)) selectWatchMarket(row);
    });

    marketWatchEl.addEventListener('keydown', event => {
      const row = event.target.closest('[data-market-symbol]');
      if (!row || !marketWatchEl.contains(row)) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        selectWatchMarket(row);
      }
    });

    prepareMarketWatchRows();

    const observer = new MutationObserver(prepareMarketWatchRows);
    observer.observe(marketWatchEl, { childList: true, subtree: true });
  }

  const quoteEl = document.createElement('div');
  quoteEl.id = 'trade-quote';
  quoteEl.className = 'small';
  quoteEl.style.marginTop = '12px';
  quoteEl.textContent = 'No price quote requested yet.';
  messageEl.insertAdjacentElement('afterend', quoteEl);

  let socket = null;
  let connecting = false;
  let requestId = 0;
  let pendingRequest = null;
  let currentProposal = null;

  const QUOTE_MAX_AGE_MS = 30 * 1000;

  function isProposalFresh(proposal = currentProposal) {
    if (!proposal || !Number.isFinite(proposal.receivedAt)) return false;

    const age = Date.now() - proposal.receivedAt;

    return age >= 0 && age <= QUOTE_MAX_AGE_MS &&
      accountEl.value === 'demo' &&
      proposal.market === marketEl.value &&
      proposal.stake === Number(stakeEl.value) &&
      proposal.contractType === contractEl.value &&
      proposal.barrier === (
        contractEl.value === 'over_under' ? barrierEl.value.trim() : ''
      ) &&
      (
        (contractEl.value === 'rise_fall' &&
          ['CALL', 'PUT'].includes(proposal.contract)) ||
        (contractEl.value === 'over_under' &&
          ['HIGHER', 'LOWER'].includes(proposal.contract))
      );
  }

  const historyBody = document.getElementById('quote-history-body');
  const historyCount = document.getElementById('quote-history-count');
  const HISTORY_KEY = 'framaks_demo_quote_history';

  function getHistory() {
    try {
      const saved = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
      return Array.isArray(saved) ? saved : [];
    } catch {
      return [];
    }
  }

  function renderHistory() {
    if (!historyBody || !historyCount) return;

    const records = getHistory();
    historyCount.textContent = records.length +
      (records.length === 1 ? ' quote recorded' : ' quotes recorded');

    historyBody.replaceChildren();

    if (!records.length) {
      const row = document.createElement('tr');
      const cell = document.createElement('td');
      cell.colSpan = 7;
      cell.className = 'muted';
      cell.textContent = 'No quotes recorded yet.';
      row.appendChild(cell);
      historyBody.appendChild(row);
      return;
    }

    records.forEach(record => {
      const row = document.createElement('tr');
      const values = [
        new Date(record.time).toLocaleString(),
        record.market,
        record.contract,
        record.barrier || '—',
        Number(record.stake).toFixed(2) + ' ' + record.currency,
        Number(record.payout).toFixed(2) + ' ' + record.currency,
        'Quote only'
      ];

      values.forEach(value => {
        const cell = document.createElement('td');
        cell.textContent = String(value);
        row.appendChild(cell);
      });

      historyBody.appendChild(row);
    });
  }

  function renderAnalytics() {
    const totalEl = document.getElementById('analytics-total');
    const averageEl = document.getElementById('analytics-average');
    const riseFallEl = document.getElementById('analytics-rise-fall');
    const overUnderEl = document.getElementById('analytics-over-under');
    const marketsEl = document.getElementById('analytics-markets');

    if (!totalEl || !averageEl || !riseFallEl ||
        !overUnderEl || !marketsEl) return;

    const records = getHistory();
    const riseFall = records.filter(r =>
      ['RISE', 'FALL'].includes(r.contract)
    ).length;
    const overUnder = records.filter(r =>
      ['OVER', 'UNDER'].includes(r.contract)
    ).length;

    const payouts = records
      .map(r => Number(r.payout))
      .filter(n => Number.isFinite(n) && n >= 0);

    const average = payouts.length
      ? payouts.reduce((sum, n) => sum + n, 0) / payouts.length
      : null;

    totalEl.textContent = String(records.length);
    riseFallEl.textContent = String(riseFall);
    overUnderEl.textContent = String(overUnder);

    const currencies = [...new Set(records.map(r => r.currency).filter(Boolean))];
    averageEl.textContent = average === null
      ? '—'
      : (currencies.length === 1
          ? average.toFixed(2) + ' ' + currencies[0]
          : average.toFixed(2) + ' (mixed currencies)');

    if (!records.length) {
      marketsEl.textContent = 'Market activity will appear when quotes are recorded.';
      return;
    }

    const counts = {};
    records.forEach(r => {
      counts[r.market] = (counts[r.market] || 0) + 1;
    });

    marketsEl.textContent = 'Market activity: ' +
      Object.entries(counts)
        .map(([market, count]) => market + ': ' + count)
        .join(' · ');
  }

  function recordQuote(record) {
    const records = getHistory();
    records.unshift(record);

    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(records.slice(0, 50)));
      renderHistory();
      renderAnalytics();
    } catch (error) {
      console.error('Could not save quote history:', error);
    }
  }

  renderHistory();
  renderAnalytics();

  let purchasing = false;
  let freshnessTimer = null;

  function setMessage(text) {
    messageEl.textContent = text;
  }

  function createRequestId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return 'man_' + window.crypto.randomUUID().replace(/-/g, '');
    }
    return 'man_' + Date.now() + '_' + Math.random().toString(36).slice(2, 12);
  }

  function refreshBuyButtonState() {
    if (purchasing) {
      buyDemoBtn.disabled = true;
      buyDemoBtn.style.background = '#526078';
      buyDemoBtn.style.cursor = 'not-allowed';
      buyDemoBtn.textContent = 'EXECUTING DEMO PURCHASE...';
      return;
    }

    if (accountEl.value !== 'demo') {
      buyDemoBtn.disabled = true;
      buyDemoBtn.style.background = '#526078';
      buyDemoBtn.style.cursor = 'not-allowed';
      buyDemoBtn.textContent = 'BUY DEMO — DEMO ACCOUNT REQUIRED';
      return;
    }

    if (isProposalFresh(currentProposal)) {
      const remainingSec = Math.max(
        1,
        Math.ceil((QUOTE_MAX_AGE_MS - (Date.now() - currentProposal.receivedAt)) / 1000)
      );
      const labelMap = { CALL: 'RISE', PUT: 'FALL', HIGHER: 'OVER', LOWER: 'UNDER' };
      const dirLabel = labelMap[currentProposal.contract] || currentProposal.contract;
      buyDemoBtn.disabled = false;
      buyDemoBtn.style.background = '#118c68';
      buyDemoBtn.style.cursor = 'pointer';
      buyDemoBtn.textContent =
        `BUY DEMO ${dirLabel} (${currentProposal.stake.toFixed(2)} ${currentProposal.currency}) · ${remainingSec}s`;
    } else {
      buyDemoBtn.disabled = true;
      buyDemoBtn.style.background = '#526078';
      buyDemoBtn.style.cursor = 'not-allowed';
      buyDemoBtn.textContent = 'BUY DEMO — REQUEST A QUOTE FIRST';
    }
  }

  function setButtons(disabled) {
    riseBtn.disabled = disabled;
    fallBtn.disabled = disabled;
    if (disabled) {
      buyDemoBtn.disabled = true;
      buyDemoBtn.style.background = '#526078';
      buyDemoBtn.style.cursor = 'not-allowed';
    } else {
      refreshBuyButtonState();
    }
  }

  async function executeDemoPurchase() {
    if (purchasing) return;
    if (!isProposalFresh(currentProposal)) {
      executionMessageEl.textContent = 'Quote expired or trading settings changed. Request a fresh Demo quote first.';
      refreshBuyButtonState();
      return;
    }

    const proposal = currentProposal;
    purchasing = true;
    setButtons(true);
    executionMessageEl.textContent = 'Submitting verified Demo purchase to server...';

    try {
      const response = await fetch('/api/demo/trades/execute', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestId: proposal.requestId,
          market: proposal.market,
          contractType: proposal.contractType,
          direction: proposal.contract,
          barrier: proposal.barrier || undefined,
          stake: proposal.stake,
          maxPrice: Number((proposal.price * 1.02).toFixed(4)),
          durationTicks: 5
        })
      });

      const data = await response.json();

      if (!response.ok || (!data.ok && !data.ambiguous)) {
        throw new Error(data.error || 'Demo trade execution was rejected by the server.');
      }

      const trade = data.trade || {};
      if (data.ambiguous) {
        executionMessageEl.textContent =
          `Ambiguous Deriv response recorded (Request ${trade.requestId || proposal.requestId}). ` +
          'Reconciling with Deriv automatically — do not submit a duplicate order.';
      } else {
        executionMessageEl.textContent =
          `Demo contract purchased! Contract ID: ${trade.contractId || 'Pending'} · ` +
          `Price: ${Number(trade.actualPurchasePrice || proposal.stake).toFixed(2)} ${trade.currency || proposal.currency} · ` +
          `Status: ${String(trade.outcome || trade.tradeStatus || 'OPEN').toUpperCase()}. Monitoring settlement...`;
      }

      // Consume this quote so the same quote cannot be purchased twice
      currentProposal = null;
      window.dispatchEvent(new CustomEvent('framaks:trade-updated', { detail: { trade } }));
    } catch (error) {
      executionMessageEl.textContent = 'Purchase blocked/failed: ' + (error.message || 'Unknown error.');
    } finally {
      purchasing = false;
      setButtons(false);
    }
  }

  function cancelPendingRequest(message) {
    if (!pendingRequest) return;

    const pending = pendingRequest;
    pendingRequest = null;
    clearTimeout(pending.timeout);
    pending.reject(new Error(message));
  }

  function closeSocket() {
    const ws = socket;
    socket = null;
    connecting = false;

    cancelPendingRequest('Demo connection closed.');

    if (ws && ws.readyState !== WebSocket.CLOSED) {
      ws.close();
    }
  }

  async function connectDemoSocket() {
    if (socket && socket.readyState === WebSocket.OPEN) return socket;

    if (connecting) {
      throw new Error('A Demo connection is already being established.');
    }

    connecting = true;

    try {
      const accountResponse = await fetch('/api/deriv/accounts', {
        credentials: 'same-origin',
        cache: 'no-store'
      });

      const accountData = await accountResponse.json();

      if (!accountResponse.ok || !accountData.ok ||
          !Array.isArray(accountData.accounts)) {
        throw new Error('Could not verify your Deriv accounts.');
      }

      const demo = accountData.accounts.find(a =>
        String(a.accountType || '').toLowerCase() === 'demo'
      );

      if (!demo || !demo.currency) {
        throw new Error('A Demo account with a valid currency is required.');
      }

      const otpResponse = await fetch('/api/deriv/demo/otp', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store'
      });

      const otpData = await otpResponse.json();

      if (!otpResponse.ok || !otpData.ok || !otpData.url) {
        throw new Error(otpData.error || 'Could not authorize the Demo connection.');
      }

      if (!otpData.url.startsWith('wss://api.derivws.com/trading/v1/options/ws/demo')) {
        throw new Error('The server returned an unexpected WebSocket address.');
      }

      const ws = new WebSocket(otpData.url);
      socket = ws;

      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(new Error('Demo WebSocket connection timed out.'));
          ws.close();
        }, 15000);

        ws.onopen = () => {
          clearTimeout(timeout);
          resolve();
        };

        ws.onerror = () => {
          clearTimeout(timeout);
          reject(new Error('Could not connect to Deriv Demo.'));
        };

        ws.onclose = () => {
          clearTimeout(timeout);
          if (socket === ws) socket = null;
          connecting = false;
          cancelPendingRequest('Demo connection closed.');
        };
      });

      ws.onerror = () => {
        if (socket === ws) socket = null;
        connecting = false;
        cancelPendingRequest('Demo WebSocket encountered a connection error.');

        if (ws.readyState !== WebSocket.CLOSED) {
          ws.close();
        }
      };

      ws.onmessage = event => {
        let response;

        try {
          response = JSON.parse(event.data);
        } catch {
          return;
        }

        if (response.error) {
          if (pendingRequest &&
              response.req_id === pendingRequest.id) {
            clearTimeout(pendingRequest.timeout);
            pendingRequest.reject(
              new Error(response.error.message || 'Deriv rejected the quote request.')
            );
            pendingRequest = null;
          }
          return;
        }

        if (response.msg_type === 'proposal' && response.proposal &&
            pendingRequest && response.req_id === pendingRequest.id) {
          clearTimeout(pendingRequest.timeout);
          pendingRequest.resolve({
            proposal: response.proposal,
            currency: pendingRequest.currency
          });
          pendingRequest = null;
        }
      };

      connecting = false;
      ws.currency = demo.currency;
      return ws;

    } catch (error) {
      connecting = false;
      socket = null;
      throw error;
    }
  }

  async function requestQuote(direction) {
    if (accountEl.value !== 'demo') {
      setMessage('Quotes are available only when Demo account is selected.');
      return;
    }

    const isOverUnder = contractEl.value === 'over_under';
    const stake = Number(stakeEl.value);
    const barrier = barrierEl.value.trim();

    if (isOverUnder) {
      if (!/^[+-]?\d+(\.\d+)?$/.test(barrier) ||
          !Number.isFinite(Number(barrier)) || Number(barrier) === 0) {
        setMessage('Enter a valid non-zero barrier, such as +0.50 or -0.50.');
        return;
      }

      if (direction === 'HIGHER' && Number(barrier) <= 0) {
        setMessage('OVER requires a positive barrier, such as +0.50.');
        return;
      }

      if (direction === 'LOWER' && Number(barrier) >= 0) {
        setMessage('UNDER requires a negative barrier, such as -0.50.');
        return;
      }
    }

    if (!Number.isFinite(stake) || stake < 0.35 || stake > 10) {
      setMessage('Enter a stake between 0.35 and 10.');
      return;
    }

    const quoteContext = {
      account: accountEl.value,
      market: marketEl.value,
      contractType: contractEl.value,
      barrier,
      stake
    };

    currentProposal = null;
    setButtons(true);
    quoteEl.textContent = 'Requesting Demo price quote...';
    setMessage('Connecting to your Deriv Demo account...');

    try {
      const ws = await connectDemoSocket();

      if (ws.readyState !== WebSocket.OPEN) {
        throw new Error('Demo connection is not open.');
      }

      if (pendingRequest) {
        throw new Error('A quote request is already processing.');
      }

      const id = ++requestId;
      const currency = ws.currency;

      const request = {
        proposal: 1,
        amount: stake,
        basis: 'stake',
        contract_type: direction,
        ...(isOverUnder ? { barrier } : {}),
        currency,
        duration: 5,
        duration_unit: 't',
        underlying_symbol: marketEl.value,
        req_id: id
      };

      const result = await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          pendingRequest = null;
          reject(new Error('Deriv did not return a quote in time.'));
        }, 15000);

        pendingRequest = {
          id,
          currency,
          resolve,
          reject,
          timeout
        };

        ws.send(JSON.stringify(request));
      });

      const p = result.proposal;

      if (accountEl.value !== quoteContext.account ||
          marketEl.value !== quoteContext.market ||
          contractEl.value !== quoteContext.contractType ||
          barrierEl.value.trim() !== quoteContext.barrier ||
          Number(stakeEl.value) !== quoteContext.stake) {
        throw new Error('Trading settings changed while the quote was processing. Request a new quote.');
      }

      if (typeof p.id !== 'string' || !p.id.trim() ||
          !Number.isFinite(Number(p.ask_price)) ||
          Number(p.ask_price) <= 0 ||
          !Number.isFinite(Number(p.payout)) ||
          Number(p.payout) <= 0 ||
          typeof result.currency !== 'string' ||
          !result.currency.trim() ||
          result.currency !== ws.currency) {
        throw new Error('Deriv returned an incomplete or invalid proposal.');
      }

      currentProposal = {
        id: p.id,
        requestId: createRequestId(),
        receivedAt: Date.now(),
        price: Number(p.ask_price),
        payout: Number(p.payout),
        currency: result.currency,
        market: marketEl.value,
        contractType: contractEl.value,
        contract: direction,
        barrier: isOverUnder ? barrier : '',
        stake: Number(stake)
      };

      quoteEl.textContent =
        'Direction: ' + ({
          CALL: 'RISE',
          PUT: 'FALL',
          HIGHER: 'OVER',
          LOWER: 'UNDER'
        }[direction] || direction) +
        ' | Market: ' + marketEl.value +
        ' | Duration: 5 ticks' +
        ' | Stake: ' + Number(p.ask_price).toFixed(2) + ' ' + result.currency +
        ' | Potential payout: ' + Number(p.payout).toFixed(2) + ' ' + result.currency;


      recordQuote({
        time: new Date().toISOString(),
        market: marketEl.value,
        contract: ({
          CALL: 'RISE',
          PUT: 'FALL',
          HIGHER: 'OVER',
          LOWER: 'UNDER'
        }[direction] || direction),
        barrier: isOverUnder ? barrier : '',
        stake: p.ask_price,
        payout: p.payout,
        currency: result.currency
      });

      setMessage('Demo quote received. Click BUY DEMO within 30s to execute via server validation.');
      executionMessageEl.textContent = 'Ready to execute verified Demo purchase.';

    } catch (error) {
      quoteEl.textContent = 'No quote available.';
      setMessage(error.message || 'Quote request failed.');
    } finally {
      setButtons(false);
    }
  }

  function updateContractControls() {
    const isJD50 = marketEl.value === 'JD50';
    const overUnderOption = contractEl.querySelector('option[value="over_under"]');

    if (overUnderOption) {
      overUnderOption.disabled = isJD50;
    }

    if (isJD50 && contractEl.value === 'over_under') {
      contractEl.value = 'rise_fall';
    }

    const overUnder = contractEl.value === 'over_under';
    barrierControl.hidden = !overUnder;
    riseBtn.textContent = overUnder ? 'OVER' : 'RISE';
    fallBtn.textContent = overUnder ? 'UNDER' : 'FALL';

    setMessage(isJD50
      ? 'JD50 supports Rise / Fall Demo quotes only. Duration: 5 ticks.'
      : overUnder
        ? 'Enter a positive barrier for OVER or negative barrier for UNDER.'
        : 'Rise / Fall Demo quotes only. Duration: 5 ticks.');
  }

  riseBtn.addEventListener('click', () =>
    requestQuote(contractEl.value === 'over_under' ? 'HIGHER' : 'CALL')
  );

  fallBtn.addEventListener('click', () =>
    requestQuote(contractEl.value === 'over_under' ? 'LOWER' : 'PUT')
  );

  buyDemoBtn.addEventListener('click', executeDemoPurchase);

  accountEl.addEventListener('change', () => {
    closeSocket();
    currentProposal = null;
    quoteEl.textContent = 'No price quote requested yet.';
    refreshBuyButtonState();
    if (accountEl.value !== 'demo') {
      setMessage('Real account is view-only. Select Demo to quote and trade.');
    } else {
      setMessage('Demo account selected. Request a quote to enable server-validated Demo purchase.');
    }
  });

  marketEl.addEventListener('change', () => {
    currentProposal = null;
    quoteEl.textContent = 'No price quote requested yet.';
    updateContractControls();
    refreshBuyButtonState();
  });

  contractEl.addEventListener('change', () => {
    currentProposal = null;
    quoteEl.textContent = 'No price quote requested yet.';
    updateContractControls();
    refreshBuyButtonState();
  });

  function invalidateQuote() {
    currentProposal = null;
    quoteEl.textContent = 'Trading settings changed. Request a new quote.';
    executionMessageEl.textContent = 'No purchase has been made.';
    refreshBuyButtonState();
  }

  stakeEl.addEventListener('input', invalidateQuote);
  barrierEl.addEventListener('input', invalidateQuote);

  freshnessTimer = setInterval(() => {
    if (currentProposal && !purchasing) {
      refreshBuyButtonState();
    }
  }, 1000);

  window.addEventListener('beforeunload', () => {
    if (freshnessTimer) clearInterval(freshnessTimer);
    closeSocket();
  });
  updateContractControls();
  refreshBuyButtonState();
  setMessage('Ready for Demo-only quotes and server-validated Demo execution. Duration: 5 ticks.');
})();
