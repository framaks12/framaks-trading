(() => {
  const statusEl = document.getElementById('deriv-connection-status');
  const selectEl = document.getElementById('deriv-account-select');
  const balanceEl = document.getElementById('deriv-account-balance');
  const detailEl = document.getElementById('deriv-account-detail');
  const noteEl = document.getElementById('deriv-account-note');
  const messageEl = document.getElementById('deriv-account-message');
  const refreshEl = document.getElementById('deriv-refresh');
  const logoutEl = document.getElementById('deriv-logout');
  const kpiBalanceEl = document.getElementById('kpi-balance');
  const kpiBalanceNoteEl = document.getElementById('kpi-balance-note');

  let accounts = [];

  function showSelectedAccount() {
    const selectedType = selectEl.value;
    const account = accounts.find(a =>
      String(a.accountType || '').toLowerCase() === selectedType
    );

    if (!account) {
      balanceEl.textContent = '—';
      if (kpiBalanceEl) kpiBalanceEl.textContent = '—';
      detailEl.textContent = 'No ' + selectedType + ' account was returned.';
      noteEl.textContent = selectedType === 'real'
        ? 'Real account is view-only. Trading is permanently disabled.'
        : 'Demo account is the default environment.';
      return;
    }

    const currency = account.currency || '';
    const balance = account.balance;
    const formatted = balance === null || balance === undefined
      ? 'Unavailable'
      : Number(balance).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) +
        (currency ? ' ' + currency : '');

    balanceEl.textContent = formatted;
    if (kpiBalanceEl && selectedType === 'demo') {
      kpiBalanceEl.textContent = formatted;
    }
    if (kpiBalanceNoteEl && selectedType === 'demo') {
      kpiBalanceNoteEl.textContent = 'Verified Demo account · ' + (account.accountId || 'DEMO');
    }

    detailEl.textContent =
      'Account ID: ' + (account.accountId || '—') + ' · Status: ' + (account.status || 'Unknown');

    noteEl.textContent = selectedType === 'real'
      ? 'Real account selected for viewing only. Real-money trading is strictly blocked on the server.'
      : 'Demo account selected. Server-validated Demo execution and risk controls active.';
  }

  async function loadAccounts() {
    statusEl.textContent = 'Checking connection...';
    messageEl.textContent = 'Loading account information...';
    refreshEl.disabled = true;

    try {
      const statusResponse = await fetch('/api/deriv/status', {
        credentials: 'same-origin',
        cache: 'no-store'
      });
      const status = await statusResponse.json();

      if (!statusResponse.ok || !status.connected) {
        accounts = [];
        selectEl.innerHTML = '<option value="demo">Demo account (default)</option>';
        selectEl.disabled = true;
        if (logoutEl) logoutEl.hidden = true;
        statusEl.textContent = 'Not connected';
        balanceEl.textContent = '—';
        if (kpiBalanceEl) kpiBalanceEl.textContent = '—';
        if (kpiBalanceNoteEl) kpiBalanceNoteEl.textContent = 'Connect Deriv to view Demo balance';
        detailEl.textContent = 'Connect your Deriv account to view balances.';
        messageEl.textContent = 'Deriv is not connected. Use Connect / Reconnect Deriv.';
        window.dispatchEvent(new CustomEvent('framaks:account-loaded', { detail: { connected: false } }));
        return;
      }

      if (logoutEl) logoutEl.hidden = false;

      const response = await fetch('/api/deriv/accounts', {
        credentials: 'same-origin',
        cache: 'no-store'
      });
      const data = await response.json();

      if (!response.ok || !data.ok || !Array.isArray(data.accounts)) {
        throw new Error(data.error || 'Account information is unavailable.');
      }

      accounts = data.accounts.filter(a =>
        ['demo', 'real'].includes(String(a.accountType || '').toLowerCase())
      );

      selectEl.innerHTML = '';
      ['demo', 'real'].forEach(type => {
        const account = accounts.find(a =>
          String(a.accountType || '').toLowerCase() === type
        );
        if (account) {
          const option = document.createElement('option');
          option.value = type;
          option.textContent = type === 'demo'
            ? 'Demo account (' + (account.accountId || 'Demo') + ')'
            : 'Real account (view only)';
          selectEl.appendChild(option);
        }
      });

      const demoAccount = accounts.find(a =>
        String(a.accountType || '').toLowerCase() === 'demo'
      );

      if (!demoAccount) {
        selectEl.innerHTML = '<option value="demo">Demo account unavailable</option>';
        selectEl.disabled = true;
        statusEl.textContent = 'Connected';
        balanceEl.textContent = '—';
        detailEl.textContent = 'No demo account was returned by Deriv.';
        messageEl.textContent = 'A verified Demo account is required before any trading features can be used.';
        window.dispatchEvent(new CustomEvent('framaks:account-loaded', { detail: { connected: true, hasDemo: false } }));
        return;
      }

      selectEl.value = 'demo';
      selectEl.disabled = false;
      statusEl.textContent = 'Deriv Demo connected';
      messageEl.textContent =
        'Verified Demo account loaded. All trade execution and bots are restricted to Demo only; Real accounts are view-only.';
      showSelectedAccount();
      window.dispatchEvent(new CustomEvent('framaks:account-loaded', {
        detail: { connected: true, hasDemo: true, demoAccount }
      }));

    } catch (error) {
      statusEl.textContent = 'Account check failed';
      balanceEl.textContent = '—';
      detailEl.textContent = 'Could not load account information.';
      messageEl.textContent = error.message || 'Please refresh or reconnect Deriv.';
    } finally {
      refreshEl.disabled = false;
    }
  }

  async function handleLogout() {
    if (!logoutEl) return;
    logoutEl.disabled = true;
    messageEl.textContent = 'Disconnecting Deriv session and stopping active bots...';
    try {
      await fetch('/api/deriv/logout', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store'
      });
    } finally {
      logoutEl.disabled = false;
      loadAccounts();
    }
  }

  selectEl.addEventListener('change', showSelectedAccount);
  refreshEl.addEventListener('click', loadAccounts);
  if (logoutEl) logoutEl.addEventListener('click', handleLogout);
  window.addEventListener('framaks:trade-updated', () => {
    setTimeout(loadAccounts, 1500);
  });
  loadAccounts();
})();
