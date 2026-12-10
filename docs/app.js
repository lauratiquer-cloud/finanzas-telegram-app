/* UI redesigned following unslop by Damir Sokolovsky (@heydamir, https://github.com/heydamir/unslop), CC BY 4.0 */

const STORAGE_KEY = 'finanzas_tg_state_v7';
const API_URL_KEY = 'finanzas_tg_api_url';
const DEFAULT_API_URL = 'https://finanzas-telegram-bot-ajo4.onrender.com';
const APP_ACCESS_KEY = 'dani_finanzas_2026';

// Toned category palette sitting harmoniously on Graphite
const CATEGORY_COLORS = {
  compras: '#d4a359',
  comida: '#e07a5f',
  transportes: '#5b9bd5',
  credito: '#c96b7c',
  gym: '#4cc38a',
  ingresos: '#4cc38a'
};

const TAB_LABELS = {
  resumen: 'Resumen',
  movimientos: 'Movimientos',
  cuentas: 'Cuentas',
  ajustes: 'Ajustes'
};

const MONTHS_ES = [
  'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'
];

const DEFAULT_STATE = {
  accounts: [
    { id: 'acc_debito', name: 'Cuenta Débito', type: 'debito', balance: 700000, creditLimit: 0 },
    { id: 'acc_credito', name: 'Tarjeta Crédito', type: 'credito', balance: 0, creditLimit: 0 },
    { id: 'acc_efectivo', name: 'Efectivo', type: 'efectivo', balance: 0, creditLimit: 0 }
  ],
  categories: [
    { id: 'compras', name: 'Compras', color: '#d4a359', type: 'gasto' },
    { id: 'comida', name: 'Comida', color: '#e07a5f', type: 'gasto' },
    { id: 'transportes', name: 'Transportes', color: '#5b9bd5', type: 'gasto' },
    { id: 'credito', name: 'Crédito', color: '#c96b7c', type: 'gasto' },
    { id: 'gym', name: 'Gym', color: '#4cc38a', type: 'gasto' },
    { id: 'ingresos', name: 'Ingresos', color: '#4cc38a', type: 'ingreso' }
  ],
  budgets: { compras: 0, comida: 0, transportes: 0, credito: 0, gym: 0 },
  transactions: [
    {
      id: 'tx_1796862055782_g8r3a',
      type: 'gasto',
      amount: 560000,
      categoryId: 'compras',
      accountId: 'acc_debito',
      description: 'Pago de seguridad social (transferencia)',
      date: '2026-12-10T00:20:55.783Z',
      source: 'telegram'
    },
    {
      id: 'tx_1796861365056_3lmhp',
      type: 'gasto',
      amount: 25000,
      categoryId: 'compras',
      accountId: 'acc_debito',
      description: 'Velitas por transferencia',
      date: '2026-12-10T00:09:25.057Z',
      source: 'telegram'
    }
  ]
};

const TRASH_SVG = '<svg class="icon" viewBox="0 0 24 24"><path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6v13a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/></svg>';
const ACCOUNT_SVG = '<svg class="icon" viewBox="0 0 24 24"><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/></svg>';

const tg = window.Telegram?.WebApp;
let state = loadLocalState();
let savedApi = localStorage.getItem(API_URL_KEY) || '';
if (!savedApi || savedApi.includes('lhr.life') || savedApi.includes('serveousercontent.com')) {
  savedApi = DEFAULT_API_URL;
  localStorage.setItem(API_URL_KEY, savedApi);
}
let apiUrl = savedApi;

function initTelegram() {
  if (!tg) return;
  tg.ready();
  tg.expand();
}

function initPeriodHeading() {
  const now = new Date();
  const mEl = document.getElementById('periodMonth');
  const yEl = document.getElementById('periodYear');
  if (mEl) mEl.textContent = MONTHS_ES[now.getMonth()];
  if (yEl) yEl.textContent = String(now.getFullYear());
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
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 2400);
}

function formatMoney(n) {
  const rounded = Math.round(Number(n || 0));
  const sign = rounded < 0 ? '-' : '';
  const abs = Math.abs(rounded).toLocaleString('es-CO', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0
  });
  return `${sign}$${abs}`;
}

function getCatColor(cat) {
  return CATEGORY_COLORS[cat?.id] || cat?.color || '#a1a1a6';
}

function getMonthKey(dateStr) {
  const d = dateStr ? new Date(dateStr) : new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function setSyncStatus(online, label) {
  const time = new Date().toLocaleTimeString('es-CO', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });
  const text = online ? `DaniBOT · en línea · ${time}` : `DaniBOT · ${label}`;

  ['syncDot', 'sideSyncDot'].forEach((id) => {
    const dot = document.getElementById(id);
    if (dot) dot.classList.toggle('online', online);
  });
  ['syncText', 'sideSyncText'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  });
}

async function apiRequest(path, options = {}) {
  if (!apiUrl) throw new Error('Sin URL configurada');
  const headers = {
    'Content-Type': 'application/json',
    'X-App-Key': APP_ACCESS_KEY,
    ...(tg?.initData ? { 'X-Telegram-Init-Data': tg.initData } : {}),
    ...(options.headers || {})
  };
  const res = await fetch(`${apiUrl.replace(/\/$/, '')}${path}`, { ...options, headers });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Error de servidor');
  return data;
}

async function syncFromBackend(silent = false) {
  if (!apiUrl) {
    setSyncStatus(false, 'local');
    return;
  }
  try {
    const remoteState = await apiRequest(`/api/state?_t=${Date.now()}`);
    state = remoteState;
    saveLocalState();
    setSyncStatus(true, 'en línea');
    renderAll();
  } catch (err) {
    setSyncStatus(false, 'sin conexión');
    if (!silent) showToast(err.message);
  }
}

function populateSelects() {
  const filterCategory = document.getElementById('filterCategory');
  const filterAccount = document.getElementById('filterAccount');

  const prevCat = filterCategory.value;
  filterCategory.innerHTML =
    '<option value="all">Categorías</option>' +
    state.categories.map((c) => `<option value="${c.id}">${c.name}</option>`).join('');
  if (prevCat) filterCategory.value = prevCat;

  const prevAcc = filterAccount.value;
  filterAccount.innerHTML =
    '<option value="all">Cuentas</option>' +
    state.accounts.map((a) => `<option value="${a.id}">${a.name}</option>`).join('');
  if (prevAcc) filterAccount.value = prevAcc;
}

function buildTxRowHtml(tx) {
  const cat = state.categories.find((c) => c.id === tx.categoryId) || { id: tx.categoryId, name: tx.categoryId };
  const acc = state.accounts.find((a) => a.id === tx.accountId) || { name: 'Cuenta' };
  const dateLabel = new Date(tx.date).toLocaleDateString('es-CO', { day: 'numeric', month: 'short' });
  const sign = tx.type === 'ingreso' ? '+' : '-';
  const dotColor = getCatColor(cat);

  return `
    <div class="tx-row">
      <div class="tx-dot-wrap">
        <span class="cat-dot" style="background-color:${dotColor}"></span>
      </div>
      <div class="tx-info">
        <div class="tx-title">${escapeHtml(tx.description || cat.name)}</div>
        <div class="tx-meta">${escapeHtml(cat.name)} · ${escapeHtml(acc.name)} · ${dateLabel}</div>
      </div>
      <div class="tx-figure ${tx.type}">${sign}${formatMoney(tx.amount)}</div>
      <button type="button" class="icon-btn" onclick="handleDeleteTx('${tx.id}')" title="Eliminar movimiento" aria-label="Eliminar movimiento">
        ${TRASH_SVG}
      </button>
    </div>
  `;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderSummary() {
  const currentMonth = getMonthKey();
  let monthIncome = 0;
  let monthExpense = 0;
  let incomeCount = 0;
  let expenseCount = 0;
  const byCategory = {};

  for (const tx of state.transactions) {
    if (getMonthKey(tx.date) !== currentMonth) continue;
    if (tx.type === 'ingreso') {
      monthIncome += tx.amount;
      incomeCount += 1;
    } else {
      monthExpense += tx.amount;
      expenseCount += 1;
      byCategory[tx.categoryId] = (byCategory[tx.categoryId] || 0) + tx.amount;
    }
  }

  const totalBalance = state.accounts.reduce((s, a) => s + Number(a.balance || 0), 0);
  const primaryAcc = state.accounts[0];

  document.getElementById('totalBalance').textContent = formatMoney(totalBalance);
  document.getElementById('cardPrimaryBalance').textContent = formatMoney(primaryAcc ? primaryAcc.balance : totalBalance);
  document.getElementById('accountSummaryCaption').textContent =
    `${state.accounts.length} ${state.accounts.length === 1 ? 'cuenta activa' : 'cuentas activas'} en COP`;

  document.getElementById('monthIncome').textContent = formatMoney(monthIncome);
  document.getElementById('monthExpense').textContent = formatMoney(monthExpense);
  document.getElementById('incomeCountCaption').textContent =
    incomeCount === 0 ? 'Sin ingresos este mes' : `${incomeCount} ${incomeCount === 1 ? 'registro' : 'registros'} este mes`;
  document.getElementById('expenseCountCaption').textContent =
    expenseCount === 0 ? 'Sin gastos este mes' : `${expenseCount} ${expenseCount === 1 ? 'registro' : 'registros'} este mes`;
  document.getElementById('monthShareTotal').textContent = formatMoney(monthExpense);

  const sideTxCount = document.getElementById('sideTxCount');
  const sideAccCount = document.getElementById('sideAccCount');
  if (sideTxCount) sideTxCount.textContent = String(state.transactions.length);
  if (sideAccCount) sideAccCount.textContent = String(state.accounts.length);

  // Expense Categories sorted by spent amount descending
  const expenseCats = state.categories
    .filter((c) => c.type === 'gasto')
    .map((c) => ({ ...c, spent: byCategory[c.id] || 0, color: getCatColor(c) }))
    .sort((a, b) => b.spent - a.spent);

  // Stacked proportional share track
  const shareTrack = document.getElementById('categoryShareTrack');
  const activeSegments = expenseCats.filter((c) => c.spent > 0);
  if (activeSegments.length === 0) {
    shareTrack.innerHTML = '<div class="share-segment" style="width:100%;background-color:var(--bg-raised)"></div>';
  } else {
    shareTrack.innerHTML = activeSegments
      .map((c) => {
        const pct = Math.max(2, (c.spent / monthExpense) * 100);
        return `<div class="share-segment" style="width:${pct.toFixed(1)}%;background-color:${c.color}" title="${escapeHtml(c.name)}: ${formatMoney(c.spent)}"></div>`;
      })
      .join('');
  }

  // Ranked category rows
  document.getElementById('categoryBreakdown').innerHTML = expenseCats
    .map((c) => {
      const pct = monthExpense > 0 ? Math.round((c.spent / monthExpense) * 100) : 0;
      const limit = Number(state.budgets?.[c.id] || 0);
      const barPct = limit > 0 ? Math.min(100, Math.round((c.spent / limit) * 100)) : pct;
      const barColor = limit > 0 && c.spent > limit ? 'var(--negative)' : c.color;
      return `
        <div class="cat-row">
          <div class="cat-row-head">
            <span class="cat-dot" style="background-color:${c.color}"></span>
            <span class="cat-name">${escapeHtml(c.name)}</span>
            <span class="cat-pct">${pct}%</span>
            <span class="cat-amt">${formatMoney(c.spent)}${limit > 0 ? ` / ${formatMoney(limit)}` : ''}</span>
          </div>
          <div class="cat-bar-bg">
            <div class="cat-bar-fill" style="width:${barPct}%;background-color:${barColor}"></div>
          </div>
        </div>
      `;
    })
    .join('');

  // Sidebar compact category list
  const sideCats = document.getElementById('sidebarCategories');
  if (sideCats) {
    sideCats.innerHTML = expenseCats
      .map(
        (c) => `
        <div class="side-cat-row">
          <span class="cat-dot" style="background-color:${c.color}"></span>
          <span>${escapeHtml(c.name)}</span>
          <span class="side-cat-amt">${formatMoney(c.spent)}</span>
        </div>
      `
      )
      .join('');
  }

  // Recent 5 transactions on Overview
  const recentEl = document.getElementById('recentTxList');
  const recent = state.transactions.slice(0, 5);
  recentEl.innerHTML =
    recent.length === 0
      ? '<div class="empty-state">Envía un mensaje o audio a DaniBOT para registrar tu primer movimiento</div>'
      : recent.map(buildTxRowHtml).join('');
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

  document.getElementById('txCount').textContent =
    `${filtered.length} ${filtered.length === 1 ? 'movimiento' : 'movimientos'}`;

  const list = document.getElementById('txList');
  list.innerHTML =
    filtered.length === 0
      ? '<div class="empty-state">Sin movimientos para este filtro</div>'
      : filtered.map(buildTxRowHtml).join('');
}

function renderAccounts() {
  const totalBalance = state.accounts.reduce((s, a) => s + Number(a.balance || 0), 0);
  const metaEl = document.getElementById('accountsTotalMeta');
  if (metaEl) metaEl.textContent = formatMoney(totalBalance);

  const typeLabel = { debito: 'Débito', credito: 'Crédito', efectivo: 'Efectivo', ahorro: 'Ahorro' };
  const list = document.getElementById('accountsList');
  list.innerHTML = state.accounts
    .map((acc) => {
      const label = typeLabel[acc.type] || acc.type;
      const extra =
        acc.type === 'credito' && acc.creditLimit > 0
          ? `${label} · Cupo ${formatMoney(acc.creditLimit)} · Disponible ${formatMoney(acc.creditLimit + acc.balance)}`
          : label;
      return `
        <div class="account-row">
          <div class="tx-dot-wrap" style="color:var(--text-muted)">${ACCOUNT_SVG}</div>
          <div class="tx-info">
            <div class="tx-title">${escapeHtml(acc.name)}</div>
            <div class="tx-meta">${extra}</div>
          </div>
          <div class="tx-figure">${formatMoney(acc.balance)}</div>
          <button type="button" class="icon-btn" onclick="handleDeleteAccount('${acc.id}')" title="Eliminar cuenta" aria-label="Eliminar cuenta">
            ${TRASH_SVG}
          </button>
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
        <label for="budget_${c.id}">${escapeHtml(c.name)} (COP)</label>
        <input id="budget_${c.id}" type="number" min="0" step="1000" value="${state.budgets?.[c.id] || 0}" />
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

function activateTab(tabId) {
  document.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabId);
  });
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `tab-${tabId}`);
  });
  const sectionLabel = document.getElementById('activeSectionLabel');
  if (sectionLabel && TAB_LABELS[tabId]) {
    sectionLabel.textContent = TAB_LABELS[tabId];
  }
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
      return showToast(err.message);
    }
  }
  const idx = state.transactions.findIndex((t) => t.id === id);
  if (idx === -1) return;
  const [tx] = state.transactions.splice(idx, 1);
  const acc = state.accounts.find((a) => a.id === tx.accountId);
  if (acc) acc.balance += tx.type === 'ingreso' ? -tx.amount : tx.amount;
  saveLocalState();
  renderAll();
  showToast('Movimiento eliminado');
};

window.handleDeleteAccount = async function (id) {
  if (state.accounts.length <= 1) return showToast('Mantén al menos una cuenta');
  if (apiUrl) {
    try {
      const res = await apiRequest(`/api/accounts/${id}`, { method: 'DELETE' });
      state = res.state;
      saveLocalState();
      renderAll();
      showToast('Cuenta eliminada');
      return;
    } catch (err) {
      return showToast(err.message);
    }
  }
  state.accounts = state.accounts.filter((a) => a.id !== id);
  saveLocalState();
  renderAll();
  showToast('Cuenta eliminada');
};

function setupEvents() {
  const apiInput = document.getElementById('apiUrlInput');
  if (apiInput) apiInput.value = apiUrl;

  document.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => activateTab(btn.dataset.tab));
  });

  const jumpBtn = document.getElementById('btnJumpMovimientos');
  if (jumpBtn) jumpBtn.addEventListener('click', () => activateTab('movimientos'));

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
        showToast('Cuenta agregada');
        return;
      } catch (err) {
        return showToast(err.message);
      }
    }

    state.accounts.push({ id: `acc_${Date.now()}`, ...payload });
    saveLocalState();
    renderAll();
    e.target.reset();
    showToast('Cuenta agregada');
  });

  ['filterSearch', 'filterRange', 'filterCategory', 'filterAccount'].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('input', renderTransactions);
    el.addEventListener('change', renderTransactions);
  });

  document.getElementById('btnSaveApi').addEventListener('click', () => {
    apiUrl = document.getElementById('apiUrlInput').value.trim();
    localStorage.setItem(API_URL_KEY, apiUrl);
    syncFromBackend();
  });

  document.getElementById('btnSyncNow').addEventListener('click', () => syncFromBackend(false));

  document.getElementById('btnSendTelegramSummary').addEventListener('click', async () => {
    if (!apiUrl) return showToast('Configura la URL del servidor en Ajustes');
    try {
      await apiRequest('/api/notify-summary', { method: 'POST' });
      showToast('Resumen enviado a tu Telegram');
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById('btnSaveBudgets').addEventListener('click', async () => {
    const newBudgets = {};
    state.categories
      .filter((c) => c.type === 'gasto')
      .forEach((c) => {
        const input = document.getElementById(`budget_${c.id}`);
        newBudgets[c.id] = Number(input?.value || 0);
      });

    if (apiUrl) {
      try {
        await apiRequest('/api/budgets', {
          method: 'POST',
          body: JSON.stringify({ budgets: newBudgets })
        });
      } catch (err) {
        return showToast(err.message);
      }
    }
    state.budgets = newBudgets;
    saveLocalState();
    renderAll();
    showToast('Topes actualizados');
  });

  document.getElementById('btnExportJson').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `dani-finanzas-${new Date().toISOString().slice(0, 10)}.json`;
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
        showToast('Respaldo importado');
      } catch (err) {
        showToast(err.message);
      }
    };
    reader.readAsText(file);
  });
}

initTelegram();
initPeriodHeading();
setupEvents();
renderAll();
if (apiUrl) {
  syncFromBackend(true);
  setInterval(() => syncFromBackend(true), 5000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) syncFromBackend(true);
  });
        }
