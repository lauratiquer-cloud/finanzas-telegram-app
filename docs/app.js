const STORAGE_KEY = 'finanzas_tg_state_v1';
const API_URL_KEY = 'finanzas_tg_api_url';

const DEFAULT_STATE = {
  accounts: [
    { id: 'acc_debito', name: 'Cuenta Débito', type: 'debito', balance: 5000, creditLimit: 0, icon: '🏦', color: '#3b82f6' },
    { id: 'acc_credito', name: 'Tarjeta Crédito', type: 'credito', balance: -1200, creditLimit: 15000, icon: '💳', color: '#ef4444' },
    { id: 'acc_efectivo', name: 'Efectivo', type: 'efectivo', balance: 850, creditLimit: 0, icon: '💵', color: '#10b981' }
  ],
  categories: [
    { id: 'compras', name: 'Compras', icon: '🛍️', color: '#8b5cf6', type: 'gasto' },
    { id: 'comida', name: 'Comida', icon: '🍔', color: '#f59e0b', type: 'gasto' },
    { id: 'transportes', name: 'Transportes', icon: '🚗', color: '#06b6d4', type: 'gasto' },
    { id: 'credito', name: 'Crédito', icon: '💳', color: '#ef4444', type: 'gasto' },
    { id: 'gym', name: 'Gym', icon: '🏋️', color: '#10b981', type: 'gasto' },
    { id: 'ingresos', name: 'Ingresos', icon: '💰', color: '#22c55e', type: 'ingreso' }
  ],
  budgets: {
    compras: 3000,
    comida: 4000,
    transportes: 1500,
    credito: 5000,
    gym: 1000
  },
  transactions: [
    {
      id: 'tx_demo_1',
      type: 'gasto',
      amount: 280,
      categoryId: 'comida',
      accountId: 'acc_debito',
      description: 'Comida del día',
      date: new Date().toISOString(),
      source: 'demo'
    },
    {
      id: 'tx_demo_2',
      type: 'gasto',
      amount: 650,
      categoryId: 'gym',
      accountId: 'acc_credito',
      description: 'Mensualidad Gym',
      date: new Date().toISOString(),
      source: 'demo'
    }
  ]
};

const tg = window.Telegram?.WebApp;
let state = loadLocalState();
let apiUrl = localStorage.getItem(API_URL_KEY) || '';
let txType = 'gasto';
let chartInstance = null;

function initTelegram() {
  if (!tg) return;
  tg.ready();
  tg.expand();
  const user = tg.initDataUnsafe?.user;
  if (user) {
    document.getElementById('userGreeting').textContent = `Hola, ${user.first_name}`;
  }
}

function loadLocalState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : structuredClone(DEFAULT_STATE);
  } catch {
    return structuredClone(DEFAULT_STATE);
  }
}

function saveLocalState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 2600);
}

function formatMoney(n) {
  return `$${Math.round(Number(n || 0)).toLocaleString('es-CO', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0
  })}`;
}

function getMonthKey(dateStr) {
  const d = dateStr ? new Date(dateStr) : new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function setSyncStatus(online, label) {
  const badge = document.getElementById('syncBadge');
  const text = document.getElementById('syncText');
  badge.classList.toggle('online', online);
  text.textContent = label;
}

async function apiRequest(path, options = {}) {
  if (!apiUrl) throw new Error('Sin URL de backend configurada');
  const headers = {
    'Content-Type': 'application/json',
    ...(tg?.initData ? { 'X-Telegram-Init-Data': tg.initData } : {}),
    ...(options.headers || {})
  };
  const res = await fetch(`${apiUrl.replace(/\/$/, '')}${path}`, { ...options, headers });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Error de servidor');
  return data;
}

async function syncFromBackend() {
  if (!apiUrl) {
    setSyncStatus(false, 'Modo Local');
    return;
  }
  try {
    const remoteState = await apiRequest('/api/state');
    state = remoteState;
    saveLocalState();
    setSyncStatus(true, 'Sincronizado');
    renderAll();
  } catch (err) {
    setSyncStatus(false, 'Sin conexión');
    showToast(`⚠️ ${err.message}`);
  }
}

function populateSelects() {
  const txCategory = document.getElementById('txCategory');
  const filterCategory = document.getElementById('filterCategory');
  const txAccount = document.getElementById('txAccount');
  const filterAccount = document.getElementById('filterAccount');

  const catsForType = state.categories.filter((c) =>
    txType === 'ingreso' ? c.type === 'ingreso' : c.type !== 'ingreso'
  );

  txCategory.innerHTML = catsForType
    .map((c) => `<option value="${c.id}">${c.icon} ${c.name}</option>`)
    .join('');

  const prevFilterCat = filterCategory.value;
  filterCategory.innerHTML =
    '<option value="all">Todas las categorías</option>' +
    state.categories.map((c) => `<option value="${c.id}">${c.icon} ${c.name}</option>`).join('');
  if (prevFilterCat) filterCategory.value = prevFilterCat;

  txAccount.innerHTML = state.accounts
    .map((a) => `<option value="${a.id}">${a.icon} ${a.name}</option>`)
    .join('');

  const prevFilterAcc = filterAccount.value;
  filterAccount.innerHTML =
    '<option value="all">Todas las cuentas</option>' +
    state.accounts.map((a) => `<option value="${a.id}">${a.icon} ${a.name}</option>`).join('');
  if (prevFilterAcc) filterAccount.value = prevFilterAcc;
}

function renderSummary() {
  const currentMonth = getMonthKey();
  let monthIncome = 0;
  let monthExpense = 0;
  const byCategory = {};

  for (const tx of state.transactions) {
    if (getMonthKey(tx.date) !== currentMonth) continue;
    if (tx.type === 'ingreso') monthIncome += tx.amount;
    else {
      monthExpense += tx.amount;
      byCategory[tx.categoryId] = (byCategory[tx.categoryId] || 0) + tx.amount;
    }
  }

  const totalBalance = state.accounts.reduce((s, a) => s + Number(a.balance || 0), 0);
  document.getElementById('totalBalance').textContent = formatMoney(totalBalance);
  document.getElementById('monthIncome').textContent = formatMoney(monthIncome);
  document.getElementById('monthExpense').textContent = formatMoney(monthExpense);

  const expenseCats = state.categories.filter((c) => c.type === 'gasto');
  const labels = expenseCats.map((c) => `${c.icon} ${c.name}`);
  const values = expenseCats.map((c) => byCategory[c.id] || 0);
  const colors = expenseCats.map((c) => c.color);

  const ctx = document.getElementById('categoryChart').getContext('2d');
  if (chartInstance) chartInstance.destroy();
  chartInstance = new Chart(ctx, {
    type: 'doughnut',
    data: {
      labels,
      datasets: [
        {
          data: values.some((v) => v > 0) ? values : [1],
          backgroundColor: values.some((v) => v > 0) ? colors : ['#334155'],
          borderWidth: 0
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          position: 'right',
          labels: { color: getComputedStyle(document.body).getPropertyValue('--text') || '#f8fafc', boxWidth: 12 }
        }
      }
    }
  });

  const barsContainer = document.getElementById('budgetBars');
  barsContainer.innerHTML = expenseCats
    .map((c) => {
      const spent = byCategory[c.id] || 0;
      const limit = Number(state.budgets?.[c.id] || 0);
      const pct = limit > 0 ? Math.min(100, Math.round((spent / limit) * 100)) : 0;
      const barColor = pct >= 100 ? '#ef4444' : pct >= 80 ? '#f59e0b' : c.color;
      return `
        <div class="budget-item">
          <div class="budget-row">
            <span>${c.icon} ${c.name}</span>
            <span>${formatMoney(spent)}${limit > 0 ? ` / ${formatMoney(limit)}` : ''}</span>
          </div>
          ${
            limit > 0
              ? `<div class="progress-track"><div class="progress-fill" style="width:${pct}%;background:${barColor}"></div></div>`
              : ''
          }
        </div>
      `;
    })
    .join('');
}

function renderTransactions() {
  const search = document.getElementById('filterSearch').value.trim().toLowerCase();
  const range = document.getElementById('filterRange').value;
  const catFilter = document.getElementById('filterCategory').value;
  const accFilter = document.getElementById('filterAccount').value;

  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startOfWeek = new Date(startOfToday);
  startOfWeek.setDate(startOfToday.getDate() - 7);
  const currentMonth = getMonthKey();

  const filtered = state.transactions.filter((tx) => {
    const d = new Date(tx.date);
    if (range === 'today' && d < startOfToday) return false;
    if (range === 'week' && d < startOfWeek) return false;
    if (range === 'month' && getMonthKey(tx.date) !== currentMonth) return false;
    if (catFilter !== 'all' && tx.categoryId !== catFilter) return false;
    if (accFilter !== 'all' && tx.accountId !== accFilter) return false;
    if (search && !(tx.description || '').toLowerCase().includes(search)) return false;
    return true;
  });

  document.getElementById('txCount').textContent = `${filtered.length} movimientos`;
  const list = document.getElementById('txList');

  if (filtered.length === 0) {
    list.innerHTML = '<p class="muted small">No hay movimientos con esos filtros.</p>';
    return;
  }

  list.innerHTML = filtered
    .map((tx) => {
      const cat = state.categories.find((c) => c.id === tx.categoryId) || { icon: '💸', name: tx.categoryId };
      const acc = state.accounts.find((a) => a.id === tx.accountId) || { name: 'Cuenta' };
      const dateLabel = new Date(tx.date).toLocaleDateString('es-MX', { day: '2-digit', month: 'short' });
      const sign = tx.type === 'ingreso' ? '+' : '-';
      return `
        <div class="tx-item">
          <div class="tx-left">
            <div class="tx-icon">${cat.icon}</div>
            <div class="tx-meta">
              <div class="tx-title">${tx.description || cat.name}</div>
              <div class="tx-sub">${cat.name} • ${acc.name} • ${dateLabel}</div>
            </div>
          </div>
          <div class="tx-right">
            <span class="amount-${tx.type}">${sign}${formatMoney(tx.amount)}</span>
            <button class="icon-btn" onclick="handleDeleteTx('${tx.id}')" title="Eliminar">🗑️</button>
          </div>
        </div>
      `;
    })
    .join('');
}

function renderAccounts() {
  const list = document.getElementById('accountsList');
  list.innerHTML = state.accounts
    .map((acc) => {
      const extra =
        acc.type === 'credito' && acc.creditLimit > 0
          ? `Límite: ${formatMoney(acc.creditLimit)} • Disp: ${formatMoney(acc.creditLimit + acc.balance)}`
          : `Tipo: ${acc.type}`;
      return `
        <div class="account-item">
          <div class="tx-left">
            <div class="tx-icon">${acc.icon}</div>
            <div class="tx-meta">
              <div class="tx-title">${acc.name}</div>
              <div class="tx-sub">${extra}</div>
            </div>
          </div>
          <div class="tx-right">
            <strong>${formatMoney(acc.balance)}</strong>
            <button class="icon-btn" onclick="handleDeleteAccount('${acc.id}')" title="Eliminar">🗑️</button>
          </div>
        </div>
      `;
    })
    .join('');
}

function renderBudgetSettings() {
  const container = document.getElementById('budgetSettings');
  const expenseCats = state.categories.filter((c) => c.type === 'gasto');
  container.innerHTML = expenseCats
    .map(
      (c) => `
      <div class="field">
        <label for="budget_${c.id}">${c.icon} Límite mensual en ${c.name}</label>
        <input id="budget_${c.id}" type="number" min="0" step="50" value="${state.budgets?.[c.id] || 0}" />
      </div>
    `
    )
    .join('');
}

function renderAll() {
  populateSelects();
  renderSummary();
  renderTransactions();
  renderAccounts();
  renderBudgetSettings();
}

window.handleDeleteTx = async function (id) {
  if (apiUrl) {
    try {
      const res = await apiRequest(`/api/transactions/${id}`, { method: 'DELETE' });
      state = res.state;
      saveLocalState();
      renderAll();
      showToast('Movimiento eliminado');
      return;
    } catch (err) {
      return showToast(`❌ ${err.message}`);
    }
  }

  const idx = state.transactions.findIndex((t) => t.id === id);
  if (idx === -1) return;
  const [tx] = state.transactions.splice(idx, 1);
  const acc = state.accounts.find((a) => a.id === tx.accountId);
  if (acc) {
    acc.balance += tx.type === 'ingreso' ? -tx.amount : tx.amount;
  }
  saveLocalState();
  renderAll();
  showToast('Movimiento eliminado');
};

window.handleDeleteAccount = async function (id) {
  if (state.accounts.length <= 1) return showToast('Debes tener al menos una cuenta');
  if (apiUrl) {
    try {
      const res = await apiRequest(`/api/accounts/${id}`, { method: 'DELETE' });
      state = res.state;
      saveLocalState();
      renderAll();
      showToast('Cuenta eliminada');
      return;
    } catch (err) {
      return showToast(`❌ ${err.message}`);
    }
  }
  state.accounts = state.accounts.filter((a) => a.id !== id);
  saveLocalState();
  renderAll();
  showToast('Cuenta eliminada');
};

function setupEvents() {
  document.getElementById('txDate').valueAsDate = new Date();
  document.getElementById('apiUrlInput').value = apiUrl;

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.nav-item').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById(`tab-${btn.dataset.tab}`).classList.add('active');
    });
  });

  document.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.seg-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      txType = btn.dataset.type;
      populateSelects();
    });
  });

  document.getElementById('txForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const amount = Number(document.getElementById('txAmount').value);
    const categoryId = document.getElementById('txCategory').value;
    const accountId = document.getElementById('txAccount').value;
    const dateVal = document.getElementById('txDate').value;
    const description = document.getElementById('txDesc').value.trim();

    const payload = {
      type: txType,
      amount,
      categoryId,
      accountId,
      description,
      date: dateVal ? new Date(`${dateVal}T12:00:00`).toISOString() : new Date().toISOString()
    };

    if (apiUrl) {
      try {
        const res = await apiRequest('/api/transactions', {
          method: 'POST',
          body: JSON.stringify(payload)
        });
        state = res.state;
        saveLocalState();
        renderAll();
        e.target.reset();
        document.getElementById('txDate').valueAsDate = new Date();
        showToast('✅ Guardado y sincronizado con Telegram');
        return;
      } catch (err) {
        return showToast(`❌ ${err.message}`);
      }
    }

    const acc = state.accounts.find((a) => a.id === accountId);
    if (acc) acc.balance += txType === 'ingreso' ? amount : -amount;
    state.transactions.unshift({ id: `tx_${Date.now()}`, ...payload, source: 'local' });
    saveLocalState();
    renderAll();
    e.target.reset();
    document.getElementById('txDate').valueAsDate = new Date();
    showToast('✅ Movimiento guardado localmente');
  });

  document.getElementById('accountForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = {
      name: document.getElementById('accName').value.trim(),
      type: document.getElementById('accType').value,
      balance: Number(document.getElementById('accBalance').value || 0),
      creditLimit: Number(document.getElementById('accLimit').value || 0)
    };

    if (apiUrl) {
      try {
        const res = await apiRequest('/api/accounts', {
          method: 'POST',
          body: JSON.stringify(payload)
        });
        state = res.state;
        saveLocalState();
        renderAll();
        e.target.reset();
        showToast('✅ Cuenta creada');
        return;
      } catch (err) {
        return showToast(`❌ ${err.message}`);
      }
    }

    const icon = payload.type === 'credito' ? '💳' : payload.type === 'efectivo' ? '💵' : '🏦';
    state.accounts.push({ id: `acc_${Date.now()}`, ...payload, icon, color: '#3b82f6' });
    saveLocalState();
    renderAll();
    e.target.reset();
    showToast('✅ Cuenta agregada');
  });

  ['filterSearch', 'filterRange', 'filterCategory', 'filterAccount'].forEach((id) => {
    document.getElementById(id).addEventListener('input', renderTransactions);
    document.getElementById(id).addEventListener('change', renderTransactions);
  });

  document.getElementById('btnSaveApi').addEventListener('click', () => {
    apiUrl = document.getElementById('apiUrlInput').value.trim();
    localStorage.setItem(API_URL_KEY, apiUrl);
    syncFromBackend();
  });

  document.getElementById('btnSyncNow').addEventListener('click', syncFromBackend);

  document.getElementById('btnSendTelegramSummary').addEventListener('click', async () => {
    if (!apiUrl) return showToast('Configura tu URL del Backend en Ajustes primero');
    try {
      await apiRequest('/api/notify-summary', { method: 'POST' });
      showToast('✈️ Resumen enviado a tu Telegram');
    } catch (err) {
      showToast(`❌ ${err.message}`);
    }
  });

  document.getElementById('btnSaveBudgets').addEventListener('click', async () => {
    const newBudgets = {};
    state.categories
      .filter((c) => c.type === 'gasto')
      .forEach((c) => {
        newBudgets[c.id] = Number(document.getElementById(`budget_${c.id}`).value || 0);
      });

    if (apiUrl) {
      try {
        await apiRequest('/api/budgets', {
          method: 'POST',
          body: JSON.stringify({ budgets: newBudgets })
        });
      } catch (err) {
        return showToast(`❌ ${err.message}`);
      }
    }
    state.budgets = newBudgets;
    saveLocalState();
    renderAll();
    showToast('🔔 Límites actualizados');
  });

  document.getElementById('btnExportJson').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `finanzas-respaldo-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
  });

  document.getElementById('importJsonInput').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(reader.result);
        if (!parsed.accounts || !parsed.transactions) throw new Error('Archivo inválido');
        state = parsed;
        saveLocalState();
        renderAll();
        showToast('✅ Respaldo importado');
      } catch (err) {
        showToast(`❌ ${err.message}`);
      }
    };
    reader.readAsText(file);
  });
}

initTelegram();
setupEvents();
renderAll();
if (apiUrl) syncFromBackend();
