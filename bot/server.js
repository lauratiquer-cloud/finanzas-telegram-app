require('dotenv').config();
const express = require('express');
const cors = require('cors');
const cron = require('node-cron');
const { readDb, writeDb, generateId, parseCOPAmount, addTransaction, setAccountBalance, deleteTransaction, buildMonthlySummary } = require('./store');
const { verifyTelegramInitData } = require('./telegramAuth');

const PORT = Number(process.env.PORT || 3000);
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || '').trim();
const ALLOWED_TELEGRAM_ID = process.env.ALLOWED_TELEGRAM_ID ? String(process.env.ALLOWED_TELEGRAM_ID).trim() : null;
const WEBAPP_URL = process.env.WEBAPP_URL || '';
const TIMEZONE = process.env.TIMEZONE || 'America/Bogota';
const DAILY_SUMMARY_CRON = process.env.DAILY_SUMMARY_CRON || '0 21 * * *';
const APP_ACCESS_KEY = process.env.APP_ACCESS_KEY || 'dani_finanzas_2026';
const PUBLIC_BACKEND_URL = (process.env.RENDER_EXTERNAL_URL || process.env.PUBLIC_BACKEND_URL || 'https://finanzas-telegram-bot-ajo4.onrender.com').replace(/\/$/, '');

if (!BOT_TOKEN) { console.error('Falta TELEGRAM_BOT_TOKEN'); process.exit(1); }
const TG_API_BASE = `https://api.telegram.org/bot${BOT_TOKEN}`;

async function tgApi(method, body = {}) {
  const res = await fetch(`${TG_API_BASE}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json();
  if (!data.ok) throw new Error(`TG ${method}: ${data.description || res.status}`);
  return data.result;
}

async function sendTelegramMessage(chatId, text, extra = {}) {
  try { return await tgApi('sendMessage', { chat_id: chatId, text, parse_mode: 'Markdown', ...extra }); }
  catch { return tgApi('sendMessage', { chat_id: chatId, text, ...extra, parse_mode: undefined }).catch(() => {}); }
}

const app = express();
app.use(cors());
app.use((req, res, next) => { res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate'); next(); });
app.use(express.json());

function requireTelegramAuth(req, res, next) {
  if (req.header('X-App-Key') === APP_ACCESS_KEY) return next();
  const initData = req.header('X-Telegram-Init-Data');
  if (!initData) return res.status(401).json({ error: 'No auth' });
  const result = verifyTelegramInitData(initData, BOT_TOKEN);
  if (!result.valid || (ALLOWED_TELEGRAM_ID && String(result.user?.id) !== ALLOWED_TELEGRAM_ID)) return res.status(403).json({ error: 'Forbidden' });
  next();
}

const isAuthorizedChat = (msg) => !ALLOWED_TELEGRAM_ID || String(msg.from?.id) === ALLOWED_TELEGRAM_ID;
const formatMoney = (n) => `$${Math.round(Number(n || 0)).toLocaleString('es-CO', { minimumFractionDigits: 0, maximumFractionDigits: 0 })} COP`;
const buildOpenAppKeyboard = () => WEBAPP_URL?.startsWith('https://') ? { inline_keyboard: [[{ text: '📱 Abrir App de Finanzas', web_app: { url: WEBAPP_URL } }]] } : undefined;

function formatSummaryMessage() {
  const s = buildMonthlySummary();
  const catLines = s.categories.filter((c) => c.type === 'gasto').map((c) => `${c.icon} *${c.name}*: ${formatMoney(s.byCategory[c.id] || 0)}`).join('\n');
  const accLines = s.accounts.map((a) => `${a.icon} *${a.name}*: ${formatMoney(a.balance)}`).join('\n');
  return [`📊 *Resumen (${s.monthKey}), Dani*`, '', `💰 Ingresos: *${formatMoney(s.totalIngresos)}*`, `💸 Gastos: *${formatMoney(s.totalGastos)}*`, '', '*Por categoría:*', catLines, '', '*Cuentas:*', accLines, '', `🏦 *Patrimonio total*: *${formatMoney(s.totalBalance)}*`].join('\n');
}

app.get('/api/health', (req, res) => res.json({ ok: true, mode: 'webhook', currency: 'COP', timestamp: new Date().toISOString() }));
app.get('/api/state', requireTelegramAuth, (req, res) => res.json(readDb()));
app.post('/api/transactions', requireTelegramAuth, (req, res) => { try { res.status(201).json(addTransaction({ ...req.body, source: 'miniapp' })); } catch (e) { res.status(400).json({ error: e.message }); } });
app.delete('/api/transactions/:id', requireTelegramAuth, (req, res) => { try { res.json({ state: deleteTransaction(req.params.id).state }); } catch (e) { res.status(404).json({ error: e.message }); } });
app.post('/api/accounts', requireTelegramAuth, (req, res) => {
  const { name, type, balance, creditLimit, icon, color } = req.body;
  if (!name) return res.status(400).json({ error: 'Nombre obligatorio' });
  const db = readDb();
  const account = { id: generateId('acc'), name: String(name).trim(), type: type || 'debito', balance: Math.round(Number(balance || 0)), creditLimit: Math.round(Number(creditLimit || 0)), icon: icon || (type === 'credito' ? '💳' : type === 'efectivo' ? '💵' : '🏦'), color: color || '#3b82f6' };
  db.accounts.push(account); writeDb(db); res.status(201).json({ account, state: db });
});
app.delete('/api/accounts/:id', requireTelegramAuth, (req, res) => {
  const db = readDb();
  if (db.accounts.length <= 1) return res.status(400).json({ error: 'Mínimo 1 cuenta' });
  db.accounts = db.accounts.filter((a) => a.id !== req.params.id); writeDb(db); res.json({ state: db });
});
app.post('/api/budgets', requireTelegramAuth, (req, res) => { const db = readDb(); db.budgets = { ...db.budgets, ...(req.body.budgets || {}) }; writeDb(db); res.json({ budgets: db.budgets, state: db }); });
app.post('/api/notify-summary', requireTelegramAuth, async (req, res) => { if (ALLOWED_TELEGRAM_ID) await sendTelegramMessage(ALLOWED_TELEGRAM_ID, formatSummaryMessage()); res.json({ ok: true }); });

async function interpretWithGemini({ textInput, audioBuffer, mimeType }) {
  if (!GEMINI_API_KEY) return null;
  const db = readDb();
  const ctx = JSON.stringify({
    accounts: db.accounts.map((a) => ({ id: a.id, name: a.name, type: a.type, balance: a.balance })),
    recent: db.transactions.slice(0, 8).map((t) => ({ id: t.id, type: t.type, amount: t.amount, categoryId: t.categoryId, description: t.description }))
  });
  const prompt = `Eres DaniBOT, asistente financiero de Dani en Colombia (COP sin decimales, ej: $25.000 COP). Estado actual: ${ctx}. Devuelve SOLO JSON válido: {"actions":[{"kind":"add_tx","type":"gasto"|"ingreso","amount":25000,"categoryId":"compras"|"comida"|"transportes"|"credito"|"gym"|"ingresos","accountType":"debito"|"credito"|"efectivo","description":"texto"},{"kind":"set_balance","accountType":"debito"|"credito"|"efectivo","balance":700000},{"kind":"delete_tx","txId":"last"|"id"}],"reply":"Respuesta amable y breve llamándola Dani"}. Reglas: 1) Gasto/compra/pago -> add_tx type=gasto. 2) Ingreso/abono/nómina -> add_tx type=ingreso categoryId=ingresos. 3) Si pide fijar/ajustar su patrimonio o saldo actual en una cuenta (ej "quiero mi patrimonio en 700000", "mi saldo es 700000") -> USA set_balance, NO add_tx. 4) Borrar -> delete_tx. 5) Saludo/consulta/resumen -> actions=[] y responde con sus datos reales. 6) SIEMPRE incluye reply en español con formato $1.000 COP.`;
  const parts = [{ text: prompt }];
  if (audioBuffer) parts.push({ inline_data: { mime_type: mimeType || 'audio/ogg', data: audioBuffer.toString('base64') } });
  if (textInput) parts.push({ text: `Mensaje de Dani: ${textInput}` });
  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ contents: [{ parts }], generationConfig: { responseMimeType: 'application/json' } }) });
  const d = await r.json();
  if (!r.ok) throw new Error(d.error?.message || `Gemini ${r.status}`);
  const raw = d.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
  return raw ? JSON.parse(raw.replace(/^```json\s*/i, '').replace(/```$/, '').trim()) : null;
}

function executeActions(actions = []) {
  const out = [];
  for (const a of actions) {
    if (a.kind === 'add_tx') {
      const amt = Math.abs(parseCOPAmount(a.amount));
      if (!amt) continue;
      const isInc = a.type === 'ingreso' || a.categoryId === 'ingresos';
      const s = addTransaction({ type: isInc ? 'ingreso' : 'gasto', amount: amt, categoryId: isInc ? 'ingresos' : a.categoryId || 'compras', accountId: a.accountType || 'debito', description: a.description || (isInc ? 'Ingreso' : 'Gasto'), source: 'telegram' });
      out.push(`${isInc ? '💰' : '💸'} *${a.description || s.transaction.categoryId}*: *${formatMoney(amt)}*\n   ${s.account.icon} ${s.account.name} → Saldo: *${formatMoney(s.account.balance)}*`);
    } else if (a.kind === 'set_balance') {
      const u = setAccountBalance(a.accountType || 'debito', a.balance);
      out.push(`🏦 *${u.account.name}* actualizada a: *${formatMoney(u.account.balance)}*`);
    } else if (a.kind === 'delete_tx') {
      try { const del = deleteTransaction(a.txId || 'last'); out.push(`🗑️ Eliminado: *${del.deleted.description}* (${formatMoney(del.deleted.amount)})`); } catch {}
    }
  }
  return out;
}

async function handleMessage(msg) {
  if (!isAuthorizedChat(msg)) return;
  try {
    const text = (msg.text || '').trim();
    if (text === '/start') return sendTelegramMessage(msg.chat.id, '👋 ¡Hola *Dani*! Escríbeme o mándame un audio y actualizaré tu app al instante.', { reply_markup: buildOpenAppKeyboard() });
    if (text === '/cuentas') {
      const db = readDb();
      const total = db.accounts.reduce((s, a) => s + a.balance, 0);
      return sendTelegramMessage(msg.chat.id, `🏦 *Tus Cuentas, Dani*\n\n${db.accounts.map((a) => `${a.icon} *${a.name}*: *${formatMoney(a.balance)}*`).join('\n')}\n\n💰 *Patrimonio:* *${formatMoney(total)}*`, { reply_markup: buildOpenAppKeyboard() });
    }
    if (text === '/resumen') return sendTelegramMessage(msg.chat.id, formatSummaryMessage(), { reply_markup: buildOpenAppKeyboard() });

    if (msg.voice || msg.audio) {
      const m = msg.voice || msg.audio;
      const fi = await tgApi('getFile', { file_id: m.file_id });
      const fr = await fetch(`https://api.telegram.org/file/bot${BOT_TOKEN}/${fi.file_path}`);
      const p = await interpretWithGemini({ audioBuffer: Buffer.from(await fr.arrayBuffer()), mimeType: m.mime_type || 'audio/ogg' });
      const lines = executeActions(p?.actions);
      return sendTelegramMessage(msg.chat.id, [p?.reply, ...lines].filter(Boolean).join('\n\n') || '✅ Listo, *Dani*.', { reply_markup: lines.length > 0 ? buildOpenAppKeyboard() : undefined });
    }
    if (text) {
      const p = await interpretWithGemini({ textInput: text });
      const lines = executeActions(p?.actions);
      return sendTelegramMessage(msg.chat.id, [p?.reply, ...lines].filter(Boolean).join('\n\n') || '✅ Te leo, *Dani*.', { reply_markup: lines.length > 0 ? buildOpenAppKeyboard() : undefined });
    }
  } catch (err) {
    return sendTelegramMessage(msg.chat.id, `⚠️ *Dani*, ocurrió un error: ${err.message}`);
  }
}

const seen = new Set();
app.post('/api/telegram-webhook', async (req, res) => {
  res.sendStatus(200);
  const upd = req.body;
  if (!upd || seen.has(upd.update_id)) return;
  seen.add(upd.update_id);
  if (seen.size > 500) seen.delete(seen.values().next().value);
  if (upd.message) await handleMessage(upd.message);
});

if (cron.validate(DAILY_SUMMARY_CRON)) { cron.schedule(DAILY_SUMMARY_CRON, () => { if (ALLOWED_TELEGRAM_ID) sendTelegramMessage(ALLOWED_TELEGRAM_ID, `🌙 *Resumen diario*\n\n${formatSummaryMessage()}`); }, { timezone: TIMEZONE }); }

app.listen(PORT, async () => {
  console.log(`Servidor en puerto ${PORT}`);
  if (PUBLIC_BACKEND_URL.startsWith('https://')) {
    try { await tgApi('setWebhook', { url: `${PUBLIC_BACKEND_URL}/api/telegram-webhook`, allowed_updates: ['message'], drop_pending_updates: false }); console.log('Webhook activo'); }
    catch (e) { console.error('Webhook err:', e.message); }
  }
});
