const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, 'data');
const DB_PATH = path.join(DATA_DIR, 'db.json');

const DEFAULT_DATA = {
  accounts: [
    { id: 'acc_debito', name: 'Cuenta Débito', type: 'debito', balance: 115000, creditLimit: 0, icon: '🏦', color: '#3b82f6' },
    { id: 'acc_credito', name: 'Tarjeta Crédito', type: 'credito', balance: 0, creditLimit: 0, icon: '💳', color: '#ef4444' },
    { id: 'acc_efectivo', name: 'Efectivo', type: 'efectivo', balance: 0, creditLimit: 0, icon: '💵', color: '#10b981' }
  ],
  categories: [
    { id: 'compras', name: 'Compras', icon: '🛍️', color: '#8b5cf6', type: 'gasto' },
    { id: 'comida', name: 'Comida', icon: '🍔', color: '#f59e0b', type: 'gasto' },
    { id: 'transportes', name: 'Transportes', icon: '🚗', color: '#06b6d4', type: 'gasto' },
    { id: 'credito', name: 'Crédito', icon: '💳', color: '#ef4444', type: 'gasto' },
    { id: 'gym', name: 'Gym', icon: '🏋️', color: '#10b981', type: 'gasto' },
    { id: 'ingresos', name: 'Ingresos', icon: '💰', color: '#22c55e', type: 'ingreso' }
  ],
  budgets: { compras: 0, comida: 0, transportes: 0, credito: 0, gym: 0 },
  transactions: [
    { id: 'tx_1796865560365_576oi', type: 'ingreso', amount: 700000, categoryId: 'ingresos', accountId: 'acc_debito', description: 'Dinero en cuenta Bancolombia', date: '2026-12-10T01:19:20.365Z', source: 'telegram-audio' },
    { id: 'tx_1796862055782_g8r3a', type: 'gasto', amount: 560000, categoryId: 'compras', accountId: 'acc_debito', description: 'Pago de seguridad social (transferencia)', date: '2026-12-10T00:20:55.783Z', source: 'telegram' },
    { id: 'tx_1796861365056_3lmhp', type: 'gasto', amount: 25000, categoryId: 'compras', accountId: 'acc_debito', description: 'Velitas por transferencia', date: '2026-12-10T00:09:25.057Z', source: 'telegram' }
  ]
};

function ensureDb() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_PATH)) fs.writeFileSync(DB_PATH, JSON.stringify(DEFAULT_DATA, null, 2), 'utf8');
}
function readDb() { ensureDb(); return JSON.parse(fs.readFileSync(DB_PATH, 'utf8')); }
function writeDb(data) { ensureDb(); const tmp = DB_PATH + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8'); fs.renameSync(tmp, DB_PATH); }
function generateId(prefix) { return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`; }
function getMonthKey(dateStr) { const d = dateStr ? new Date(dateStr) : new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; }
function formatCOP(n) { return `$${Math.round(Number(n || 0)).toLocaleString('es-CO', { minimumFractionDigits: 0, maximumFractionDigits: 0 })} COP`; }
function parseCOPAmount(raw) { if (typeof raw === 'number') return Math.round(raw); return Number(String(raw || '').trim().replace(/\$/g, '').replace(/\./g, '').replace(/,/g, '')); }

function addTransaction({ type, amount, categoryId, accountId, description, date, source = 'web' }) {
  const db = readDb();
  const numericAmount = parseCOPAmount(amount);
  if (!Number.isFinite(numericAmount) || numericAmount <= 0) throw new Error('El monto debe ser un número positivo.');
  const account = db.accounts.find((a) => a.id === accountId) || db.accounts[0];
  if (!account) throw new Error('No hay cuentas configuradas.');
  const tx = {
    id: generateId('tx'),
    type: type === 'ingreso' ? 'ingreso' : 'gasto',
    amount: Math.round(numericAmount),
    categoryId: categoryId || (type === 'ingreso' ? 'ingresos' : 'compras'),
    accountId: account.id,
    description: (description || '').trim(),
    date: date || new Date().toISOString(),
    source
  };
  account.balance = tx.type === 'ingreso' ? Math.round(account.balance + tx.amount) : Math.round(account.balance - tx.amount);
  db.transactions.unshift(tx);
  writeDb(db);
  return { transaction: tx, account, alerts: checkAlerts(db, tx, account), state: db };
}

function deleteTransaction(txId) {
  const db = readDb();
  const idx = db.transactions.findIndex((t) => t.id === txId);
  if (idx === -1) throw new Error('Movimiento no encontrado.');
  const [tx] = db.transactions.splice(idx, 1);
  const account = db.accounts.find((a) => a.id === tx.accountId);
  if (account) account.balance = tx.type === 'ingreso' ? Math.round(account.balance - tx.amount) : Math.round(account.balance + tx.amount);
  writeDb(db);
  return db;
}

function checkAlerts(db, tx, account) {
  const alerts = [];
  if (tx.type === 'gasto') {
    const budget = db.budgets?.[tx.categoryId];
    if (budget && budget > 0) {
      const currentMonth = getMonthKey(tx.date);
      const monthSpent = db.transactions.filter((t) => t.type === 'gasto' && t.categoryId === tx.categoryId && getMonthKey(t.date) === currentMonth).reduce((sum, t) => sum + t.amount, 0);
      if (monthSpent >= budget) alerts.push(`⚠️ *Alerta de presupuesto*: Superaste tu límite mensual en *${tx.categoryId}* (${formatCOP(monthSpent)} / ${formatCOP(budget)}).`);
      else if (monthSpent >= budget * 0.8) alerts.push(`🔔 *Aviso*: Llevas el ${Math.round((monthSpent / budget) * 100)}% en *${tx.categoryId}* (${formatCOP(monthSpent)} / ${formatCOP(budget)}).`);
    }
  }
  return alerts;
}

function buildMonthlySummary(monthKey = getMonthKey()) {
  const db = readDb();
  const monthTxs = db.transactions.filter((t) => getMonthKey(t.date) === monthKey);
  let totalIngresos = 0, totalGastos = 0;
  const byCategory = {};
  for (const tx of monthTxs) {
    if (tx.type === 'ingreso') totalIngresos += tx.amount;
    else { totalGastos += tx.amount; byCategory[tx.categoryId] = (byCategory[tx.categoryId] || 0) + tx.amount; }
  }
  const totalBalance = db.accounts.reduce((sum, a) => sum + a.balance, 0);
  return { monthKey, totalIngresos, totalGastos, neto: totalIngresos - totalGastos, totalBalance, byCategory, accounts: db.accounts, categories: db.categories, budgets: db.budgets };
}

module.exports = { readDb, writeDb, generateId, parseCOPAmount, formatCOP, addTransaction, deleteTransaction, buildMonthlySummary, getMonthKey };
