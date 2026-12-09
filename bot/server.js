require('dotenv').config();
const express = require('express');
const cors = require('cors');
const cron = require('node-cron');
const TelegramBot = require('node-telegram-bot-api');

const {
  readDb,
  writeDb,
  generateId,
  addTransaction,
  deleteTransaction,
  buildMonthlySummary
} = require('./store');
const { verifyTelegramInitData } = require('./telegramAuth');

const PORT = Number(process.env.PORT || 3000);
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const ALLOWED_TELEGRAM_ID = process.env.ALLOWED_TELEGRAM_ID
  ? String(process.env.ALLOWED_TELEGRAM_ID).trim()
  : null;
const WEBAPP_URL = process.env.WEBAPP_URL || '';
const TIMEZONE = process.env.TIMEZONE || 'America/Mexico_City';
const DAILY_SUMMARY_CRON = process.env.DAILY_SUMMARY_CRON || '0 21 * * *';

if (!BOT_TOKEN) {
  console.error('❌ Falta TELEGRAM_BOT_TOKEN en el archivo .env');
  process.exit(1);
}

const bot = new TelegramBot(BOT_TOKEN, { polling: true });
const app = express();

app.use(cors());
app.use(express.json());

function requireTelegramAuth(req, res, next) {
  const initData = req.header('X-Telegram-Init-Data');
  if (!initData) {
    return res.status(401).json({ error: 'Falta cabecera X-Telegram-Init-Data' });
  }
  const result = verifyTelegramInitData(initData, BOT_TOKEN);
  if (!result.valid) {
    return res.status(403).json({ error: 'Firma de Telegram inválida', reason: result.reason });
  }
  if (ALLOWED_TELEGRAM_ID && String(result.user?.id) !== ALLOWED_TELEGRAM_ID) {
    return res.status(403).json({ error: 'Usuario de Telegram no autorizado' });
  }
  req.telegramUser = result.user;
  next();
}

function isAuthorizedChat(msg) {
  if (!ALLOWED_TELEGRAM_ID) return true;
  return String(msg.from?.id) === ALLOWED_TELEGRAM_ID;
}

function formatMoney(n) {
  return `$${Number(n || 0).toLocaleString('es-MX', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;
}

function formatSummaryMessage() {
  const summary = buildMonthlySummary();
  const catLines = summary.categories
    .filter((c) => c.type === 'gasto')
    .map((c) => {
      const spent = summary.byCategory[c.id] || 0;
      const limit = summary.budgets?.[c.id];
      const limitText = limit ? ` / ${formatMoney(limit)}` : '';
      return `${c.icon} *${c.name}*: ${formatMoney(spent)}${limitText}`;
    })
    .join('\n');

  const accLines = summary.accounts
    .map((a) => {
      const extra =
        a.type === 'credito' && a.creditLimit > 0
          ? ` (disp: ${formatMoney(a.creditLimit + a.balance)})`
          : '';
      return `${a.icon} *${a.name}*: ${formatMoney(a.balance)}${extra}`;
    })
    .join('\n');

  return [
    `📊 *Resumen del Mes (${summary.monthKey})*`,
    '',
    `💰 Ingresos: *${formatMoney(summary.totalIngresos)}*`,
    `💸 Gastos: *${formatMoney(summary.totalGastos)}*`,
    `📈 Balance neto del mes: *${formatMoney(summary.neto)}*`,
    '',
    `*Gastos por categoría:*`,
    catLines,
    '',
    `*Cuentas y tarjetas:*`,
    accLines,
    '',
    `🏦 *Patrimonio total*: *${formatMoney(summary.totalBalance)}*`
  ].join('\n');
}

async function notifyOwner(text) {
  if (!ALLOWED_TELEGRAM_ID) return;
  try {
    await bot.sendMessage(ALLOWED_TELEGRAM_ID, text, { parse_mode: 'Markdown' });
  } catch (err) {
    console.error('Error enviando notificación a Telegram:', err.message);
  }
}

app.get('/api/health', (req, res) => {
  res.json({ ok: true, status: 'running', timestamp: new Date().toISOString() });
});

app.get('/api/state', requireTelegramAuth, (req, res) => {
  res.json(readDb());
});

app.post('/api/transactions', requireTelegramAuth, async (req, res) => {
  try {
    const result = addTransaction({ ...req.body, source: 'miniapp' });
    if (result.alerts.length > 0) {
      await notifyOwner(result.alerts.join('\n'));
    }
    res.status(201).json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/transactions/:id', requireTelegramAuth, (req, res) => {
  try {
    const state = deleteTransaction(req.params.id);
    res.json({ state });
  } catch (err) {
    res.status(404).json({ error: err.message });
  }
});

app.post('/api/accounts', requireTelegramAuth, (req, res) => {
  const { name, type, balance, creditLimit, icon, color } = req.body;
  if (!name) return res.status(400).json({ error: 'El nombre de la cuenta es obligatorio.' });

  const db = readDb();
  const account = {
    id: generateId('acc'),
    name: String(name).trim(),
    type: type || 'debito',
    balance: Number(balance || 0),
    creditLimit: Number(creditLimit || 0),
    icon: icon || (type === 'credito' ? '💳' : type === 'efectivo' ? '💵' : '🏦'),
    color: color || '#3b82f6'
  };
  db.accounts.push(account);
  writeDb(db);
  res.status(201).json({ account, state: db });
});

app.put('/api/accounts/:id', requireTelegramAuth, (req, res) => {
  const db = readDb();
  const acc = db.accounts.find((a) => a.id === req.params.id);
  if (!acc) return res.status(404).json({ error: 'Cuenta no encontrada.' });

  const { name, type, balance, creditLimit, icon, color } = req.body;
  if (name !== undefined) acc.name = String(name).trim();
  if (type !== undefined) acc.type = type;
  if (balance !== undefined) acc.balance = Number(balance);
  if (creditLimit !== undefined) acc.creditLimit = Number(creditLimit);
  if (icon !== undefined) acc.icon = icon;
  if (color !== undefined) acc.color = color;

  writeDb(db);
  res.json({ account: acc, state: db });
});

app.delete('/api/accounts/:id', requireTelegramAuth, (req, res) => {
  const db = readDb();
  if (db.accounts.length <= 1) {
    return res.status(400).json({ error: 'Debes mantener al menos una cuenta.' });
  }
  db.accounts = db.accounts.filter((a) => a.id !== req.params.id);
  writeDb(db);
  res.json({ state: db });
});

app.post('/api/budgets', requireTelegramAuth, (req, res) => {
  const { budgets } = req.body;
  const db = readDb();
  db.budgets = { ...db.budgets, ...(budgets || {}) };
  writeDb(db);
  res.json({ budgets: db.budgets, state: db });
});

app.post('/api/notify-summary', requireTelegramAuth, async (req, res) => {
  await notifyOwner(formatSummaryMessage());
  res.json({ ok: true });
});

function buildOpenAppKeyboard() {
  if (!WEBAPP_URL || !WEBAPP_URL.startsWith('https://')) return undefined;
  return {
    inline_keyboard: [[{ text: '📱 Abrir App de Finanzas', web_app: { url: WEBAPP_URL } }]]
  };
}

bot.onText(/\/start/, (msg) => {
  if (!isAuthorizedChat(msg)) {
    return bot.sendMessage(msg.chat.id, '⛔ No tienes permiso para usar este bot.');
  }

  const text = [
    `👋 ¡Hola *${msg.from?.first_name || 'Usuario'}*!`,
    '',
    'Tu bot de *Finanzas Personales* está conectado y sincronizado.',
    '',
    '*Comandos rápidos:*',
    '• `/gasto 150 comida Tacos` — Registrar gasto',
    '• `/ingreso 5000 Nómina` — Registrar ingreso',
    '• `/cuentas` — Ver saldos de tus cuentas',
    '• `/resumen` — Resumen del mes por categorías',
    '• `/alerta comida 3500` — Configurar alerta mensual',
    '',
    '💡 *Tip:* También puedes escribir directo algo como `comida 120` o `gym 550` para registrarlo al instante.'
  ].join('\n');

  bot.sendMessage(msg.chat.id, text, {
    parse_mode: 'Markdown',
    reply_markup: buildOpenAppKeyboard()
  });
});

bot.onText(/\/cuentas/, (msg) => {
  if (!isAuthorizedChat(msg)) return;
  const db = readDb();
  const lines = db.accounts.map((a) => {
    const extra =
      a.type === 'credito' && a.creditLimit > 0
        ? `\n   Límite: ${formatMoney(a.creditLimit)} | Disponible: ${formatMoney(a.creditLimit + a.balance)}`
        : '';
    return `${a.icon} *${a.name}* (${a.type}): *${formatMoney(a.balance)}*${extra}`;
  });
  const total = db.accounts.reduce((s, a) => s + a.balance, 0);
  bot.sendMessage(
    msg.chat.id,
    `🏦 *Tus Cuentas*\n\n${lines.join('\n\n')}\n\n💰 *Total neto:* ${formatMoney(total)}`,
    { parse_mode: 'Markdown', reply_markup: buildOpenAppKeyboard() }
  );
});

bot.onText(/\/resumen/, (msg) => {
  if (!isAuthorizedChat(msg)) return;
  bot.sendMessage(msg.chat.id, formatSummaryMessage(), {
    parse_mode: 'Markdown',
    reply_markup: buildOpenAppKeyboard()
  });
});

bot.onText(/\/alerta\s+(\S+)\s+(\d+(?:\.\d+)?)/, (msg, match) => {
  if (!isAuthorizedChat(msg)) return;
  const catInput = match[1].toLowerCase();
  const limit = Number(match[2]);
  const db = readDb();
  const cat = db.categories.find(
    (c) => c.id.toLowerCase() === catInput || c.name.toLowerCase() === catInput
  );
  if (!cat) {
    return bot.sendMessage(
      msg.chat.id,
      `❌ Categoría "${catInput}" no encontrada. Disponibles: ${db.categories.map((c) => c.id).join(', ')}`
    );
  }
  db.budgets[cat.id] = limit;
  writeDb(db);
  bot.sendMessage(
    msg.chat.id,
    `🔔 Alerta actualizada: *${cat.icon} ${cat.name}* -> límite mensual de *${formatMoney(limit)}*`,
    { parse_mode: 'Markdown' }
  );
});

function resolveCategoryAndAccount(db, catToken, restTokens) {
  const normalized = (catToken || '').toLowerCase();
  const category =
    db.categories.find(
      (c) => c.id.toLowerCase() === normalized || c.name.toLowerCase().includes(normalized)
    ) || db.categories.find((c) => c.id === 'compras');

  let account = db.accounts[0];
  let noteTokens = [...restTokens];

  if (restTokens.length > 0) {
    const accCandidate = restTokens[0].toLowerCase();
    const matchedAcc = db.accounts.find((a) => a.name.toLowerCase().includes(accCandidate));
    if (matchedAcc) {
      account = matchedAcc;
      noteTokens = restTokens.slice(1);
    }
  }

  return { category, account, description: noteTokens.join(' ') };
}

bot.onText(/\/gasto\s+(\d+(?:\.\d+)?)\s+(\S+)(?:\s+(.*))?/, (msg, match) => {
  if (!isAuthorizedChat(msg)) return;
  const amount = Number(match[1]);
  const catToken = match[2];
  const rest = match[3] ? match[3].trim().split(/\s+/) : [];
  const db = readDb();
  const { category, account, description } = resolveCategoryAndAccount(db, catToken, rest);

  try {
    const res = addTransaction({
      type: 'gasto',
      amount,
      categoryId: category.id,
      accountId: account.id,
      description,
      source: 'telegram'
    });
    const reply = [
      `✅ *Gasto registrado*`,
      `${category.icon} Categoría: *${category.name}*`,
      `💸 Monto: *${formatMoney(amount)}*`,
      `${account.icon} Cuenta: *${account.name}* (Nuevo saldo: ${formatMoney(res.account.balance)})`,
      description ? `📝 Nota: ${description}` : '',
      ...res.alerts
    ]
      .filter(Boolean)
      .join('\n');
    bot.sendMessage(msg.chat.id, reply, { parse_mode: 'Markdown' });
  } catch (err) {
    bot.sendMessage(msg.chat.id, `❌ Error: ${err.message}`);
  }
});

bot.onText(/\/ingreso\s+(\d+(?:\.\d+)?)(?:\s+(.*))?/, (msg, match) => {
  if (!isAuthorizedChat(msg)) return;
  const amount = Number(match[1]);
  const rest = match[2] ? match[2].trim().split(/\s+/) : [];
  const db = readDb();

  let account = db.accounts[0];
  let noteTokens = [...rest];
  if (rest.length > 0) {
    const matchedAcc = db.accounts.find((a) =>
      a.name.toLowerCase().includes(rest[0].toLowerCase())
    );
    if (matchedAcc) {
      account = matchedAcc;
      noteTokens = rest.slice(1);
    }
  }

  try {
    const res = addTransaction({
      type: 'ingreso',
      amount,
      categoryId: 'ingresos',
      accountId: account.id,
      description: noteTokens.join(' '),
      source: 'telegram'
    });
    bot.sendMessage(
      msg.chat.id,
      `💰 *Ingreso registrado*\nMonto: *${formatMoney(amount)}*\n${account.icon} Cuenta: *${account.name}* (Nuevo saldo: ${formatMoney(res.account.balance)})`,
      { parse_mode: 'Markdown' }
    );
  } catch (err) {
    bot.sendMessage(msg.chat.id, `❌ Error: ${err.message}`);
  }
});

bot.on('message', (msg) => {
  if (!isAuthorizedChat(msg) || !msg.text || msg.text.startsWith('/')) return;

  const parts = msg.text.trim().split(/\s+/);
  if (parts.length < 2) return;

  const maybeCat = parts[0].toLowerCase();
  const maybeAmount = Number(parts[1]);
  if (!Number.isFinite(maybeAmount) || maybeAmount <= 0) return;

  const db = readDb();
  const cat = db.categories.find(
    (c) => c.id.toLowerCase() === maybeCat || c.name.toLowerCase() === maybeCat
  );
  if (!cat) return;

  const { account, description } = resolveCategoryAndAccount(db, cat.id, parts.slice(2));
  const res = addTransaction({
    type: cat.type === 'ingreso' ? 'ingreso' : 'gasto',
    amount: maybeAmount,
    categoryId: cat.id,
    accountId: account.id,
    description,
    source: 'telegram'
  });

  const reply = [
    `⚡ *Registro rápido guardado*`,
    `${cat.icon} *${cat.name}*: *${formatMoney(maybeAmount)}*`,
    `${account.icon} ${account.name}: ${formatMoney(res.account.balance)}`,
    ...res.alerts
  ].join('\n');

  bot.sendMessage(msg.chat.id, reply, { parse_mode: 'Markdown' });
});

if (cron.validate(DAILY_SUMMARY_CRON)) {
  cron.schedule(
    DAILY_SUMMARY_CRON,
    () => {
      notifyOwner(`🌙 *Resumen automático diario*\n\n${formatSummaryMessage()}`);
    },
    { timezone: TIMEZONE }
  );
}

app.listen(PORT, () => {
  console.log(`🚀 Servidor API + Bot de Telegram escuchando en http://localhost:${PORT}`);
});
