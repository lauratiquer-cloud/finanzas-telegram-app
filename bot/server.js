require('dotenv').config();
const fs = require('fs');
const path = require('path');
const express = require('express');
const cors = require('cors');
const cron = require('node-cron');
const { readDb, writeDb, generateId, parseCOPAmount, addTransaction, deleteTransaction, buildMonthlySummary } = require('./store');
const { verifyTelegramInitData } = require('./telegramAuth');

const PORT = Number(process.env.PORT || 3000);
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || '').trim();
const ALLOWED_TELEGRAM_ID = process.env.ALLOWED_TELEGRAM_ID ? String(process.env.ALLOWED_TELEGRAM_ID).trim() : null;
const WEBAPP_URL = process.env.WEBAPP_URL || '';
const TIMEZONE = process.env.TIMEZONE || 'America/Bogota';
const DAILY_SUMMARY_CRON = process.env.DAILY_SUMMARY_CRON || '0 21 * * *';
const APP_ACCESS_KEY = process.env.APP_ACCESS_KEY || 'dani_finanzas_2026';

if (!BOT_TOKEN) { console.error('❌ Falta TELEGRAM_BOT_TOKEN'); process.exit(1); }
const TG_API_BASE = `https://api.telegram.org/bot${BOT_TOKEN}`;

async function tgApi(method, body = {}) {
  const res = await fetch(`${TG_API_BASE}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json();
  if (!data.ok) throw new Error(`Telegram API ${method}: ${data.description || res.status}`);
  return data.result;
}

async function sendTelegramMessage(chatId, text, extra = {}) {
  try { return await tgApi('sendMessage', { chat_id: chatId, text, parse_mode: 'Markdown', ...extra }); }
  catch { return tgApi('sendMessage', { chat_id: chatId, text, ...extra, parse_mode: undefined }).catch(() => {}); }
}

const app = express();
app.use(cors());
app.use(express.json());

function requireTelegramAuth(req, res, next) {
  const appKey = req.header('X-App-Key');
  if (appKey && appKey === APP_ACCESS_KEY) return next();
  const initData = req.header('X-Telegram-Init-Data');
  if (!initData) return res.status(401).json({ error: 'Falta cabecera de autenticación' });
  const result = verifyTelegramInitData(initData, BOT_TOKEN);
  if (!result.valid) return res.status(403).json({ error: 'Firma de Telegram inválida' });
  if (ALLOWED_TELEGRAM_ID && String(result.user?.id) !== ALLOWED_TELEGRAM_ID) return res.status(403).json({ error: 'No autorizado' });
  req.telegramUser = result.user;
  next();
}

function isAuthorizedChat(msg) { return !ALLOWED_TELEGRAM_ID || String(msg.from?.id) === ALLOWED_TELEGRAM_ID; }
function formatMoney(n) { return `$${Math.round(Number(n || 0)).toLocaleString('es-CO', { minimumFractionDigits: 0, maximumFractionDigits: 0 })} COP`; }

function formatSummaryMessage() {
  const s = buildMonthlySummary();
  const catLines = s.categories.filter((c) => c.type === 'gasto').map((c) => `${c.icon} *${c.name}*: ${formatMoney(s.byCategory[c.id] || 0)}`).join('\n');
  const accLines = s.accounts.map((a) => `${a.icon} *${a.name}*: ${formatMoney(a.balance)}`).join('\n');
  return [`📊 *Resumen del Mes (${s.monthKey})*`, '', `💰 Ingresos: *${formatMoney(s.totalIngresos)}*`, `💸 Gastos: *${formatMoney(s.totalGastos)}*`, `📈 Balance neto: *${formatMoney(s.neto)}*`, '', '*Gastos por categoría:*', catLines, '', '*Cuentas:*', accLines, '', `🏦 *Patrimonio total*: *${formatMoney(s.totalBalance)}*`].join('\n');
}

app.get('/api/health', (req, res) => res.json({ ok: true, status: 'running', currency: 'COP', timestamp: new Date().toISOString() }));
app.get('/api/state', requireTelegramAuth, (req, res) => res.json(readDb()));
app.post('/api/transactions', requireTelegramAuth, (req, res) => { try { res.status(201).json(addTransaction({ ...req.body, source: 'miniapp' })); } catch (err) { res.status(400).json({ error: err.message }); } });
app.delete('/api/transactions/:id', requireTelegramAuth, (req, res) => { try { res.json({ state: deleteTransaction(req.params.id) }); } catch (err) { res.status(404).json({ error: err.message }); } });
app.post('/api/accounts', requireTelegramAuth, (req, res) => {
  const { name, type, balance, creditLimit, icon, color } = req.body;
  if (!name) return res.status(400).json({ error: 'Nombre obligatorio.' });
  const db = readDb();
  const account = { id: generateId('acc'), name: String(name).trim(), type: type || 'debito', balance: Math.round(Number(balance || 0)), creditLimit: Math.round(Number(creditLimit || 0)), icon: icon || (type === 'credito' ? '💳' : type === 'efectivo' ? '💵' : '🏦'), color: color || '#3b82f6' };
  db.accounts.push(account); writeDb(db); res.status(201).json({ account, state: db });
});
app.delete('/api/accounts/:id', requireTelegramAuth, (req, res) => {
  const db = readDb();
  if (db.accounts.length <= 1) return res.status(400).json({ error: 'Debes mantener al menos una cuenta.' });
  db.accounts = db.accounts.filter((a) => a.id !== req.params.id); writeDb(db); res.json({ state: db });
});
app.post('/api/budgets', requireTelegramAuth, (req, res) => { const db = readDb(); db.budgets = { ...db.budgets, ...(req.body.budgets || {}) }; writeDb(db); res.json({ budgets: db.budgets, state: db }); });
app.post('/api/notify-summary', requireTelegramAuth, async (req, res) => { if (ALLOWED_TELEGRAM_ID) await sendTelegramMessage(ALLOWED_TELEGRAM_ID, formatSummaryMessage()); res.json({ ok: true }); });

function buildOpenAppKeyboard() { return WEBAPP_URL?.startsWith('https://') ? { inline_keyboard: [[{ text: '📱 Abrir App de Finanzas', web_app: { url: WEBAPP_URL } }]] } : undefined; }

async function parseAudioWithGemini(audioBuffer, mimeType = 'audio/ogg') {
  if (!GEMINI_API_KEY) return null;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;
  const prompt = 'Escucha este audio en español de Colombia sobre finanzas personales. Extrae todos los gastos o ingresos mencionados y responde SOLO con JSON válido: {"transcript":"texto","items":[{"type":"gasto","amount":25000,"categoryId":"compras","accountType":"debito","description":"Descripción corta"}]}. categoryId: compras|comida|transportes|credito|gym|ingresos. accountType: debito|credito|efectivo. amount: entero COP sin decimales.';
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: mimeType, data: audioBuffer.toString('base64') } }] }], generationConfig: { responseMimeType: 'application/json' } }) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error?.message || `Gemini ${res.status}`);
  const raw = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
  return raw ? JSON.parse(raw.replace(/^```json\s*/i, '').replace(/```$/, '').trim()) : null;
}

async function handleMessage(msg) {
  if (msg.voice || msg.audio) {
    if (!isAuthorizedChat(msg)) return;
    try {
      const media = msg.voice || msg.audio;
      const fileInfo = await tgApi('getFile', { file_id: media.file_id });
      const res = await fetch(`https://api.telegram.org/file/bot${BOT_TOKEN}/${fileInfo.file_path}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (GEMINI_API_KEY) {
        const parsed = await parseAudioWithGemini(buf, media.mime_type || 'audio/ogg');
        if (parsed?.items?.length > 0) {
          const db = readDb();
          const lines = [];
          for (const item of parsed.items) {
            const amount = parseCOPAmount(item.amount);
            if (!Number.isFinite(amount) || amount <= 0) continue;
            const account = db.accounts.find((a) => a.type === item.accountType) || db.accounts[0];
            const cat = db.categories.find((c) => c.id === item.categoryId) || db.categories[0];
            const saved = addTransaction({ type: item.type === 'ingreso' ? 'ingreso' : 'gasto', amount, categoryId: cat.id, accountId: account.id, description: item.description || parsed.transcript || cat.name, source: 'telegram-audio' });
            lines.push(`${cat.icon} *${cat.name}*: *${formatMoney(amount)}* — ${item.description || ''}\n   ${account.icon} ${account.name} (Saldo: ${formatMoney(saved.account.balance)})`);
          }
          if (lines.length > 0) return sendTelegramMessage(msg.chat.id, `✅ Listo *Dani*, registré desde tu audio:\n\n${lines.join('\n\n')}`);
        }
        if (parsed?.transcript) return handleMessage({ ...msg, voice: undefined, audio: undefined, text: parsed.transcript });
      }
      return sendTelegramMessage(msg.chat.id, '🎙️ Recibí tu audio, *Dani*, pero no detecté montos.');
    } catch (err) { return sendTelegramMessage(msg.chat.id, '❌ No pude procesar el audio, *Dani*.'); }
  }

  const text = (msg.text || '').trim();
  if (!text || !isAuthorizedChat(msg)) return;
  const lower = text.toLowerCase();

  if (text.startsWith('/start')) return sendTelegramMessage(msg.chat.id, '👋 ¡Hola *Dani*! Ya puedes escribirme o mandarme audios con tus gastos o ingresos.', { reply_markup: buildOpenAppKeyboard() });
  if (text.startsWith('/cuentas') || /^(cuentas|saldos|mis cuentas)$/i.test(lower)) {
    const db = readDb();
    const lines = db.accounts.map((a) => `${a.icon} *${a.name}*: *${formatMoney(a.balance)}*`).join('\n');
    const total = db.accounts.reduce((s, a) => s + a.balance, 0);
    return sendTelegramMessage(msg.chat.id, `🏦 *Tus Cuentas, Dani*\n\n${lines}\n\n💰 *Total neto:* ${formatMoney(total)}`, { reply_markup: buildOpenAppKeyboard() });
  }
  if (text.startsWith('/resumen') || /^(resumen|gastos|mis gastos|movimientos)$/i.test(lower)) return sendTelegramMessage(msg.chat.id, formatSummaryMessage(), { reply_markup: buildOpenAppKeyboard() });
  if (/\b(sin l[ií]mites|no pongas l[ií]mites|quitar l[ií]mites)\b/i.test(lower)) { const db = readDb(); db.budgets = { compras: 0, comida: 0, transportes: 0, credito: 0, gym: 0 }; writeDb(db); return sendTelegramMessage(msg.chat.id, '✅ Listo *Dani*, quité todos los límites de gastos.'); }

  const numMatch = text.match(/\b(\d{1,3}(?:[.,]\d{3})+|\d{3,})\b/);
  if (numMatch) {
    const amount = parseCOPAmount(numMatch[1]);
    if (Number.isFinite(amount) && amount > 0) {
      const db = readDb();
      const isIncome = /\b(ingres[oó]|recib[ií]|me pagaron|entraron|n[oó]mina|sueldo|abono)\b/i.test(lower);
      let categoryId = isIncome ? 'ingresos' : 'compras';
      if (!isIncome) {
        if (/\b(comida|almuerzo|cena|desayuno|caf[eé]|restaurante|domicilio|rappi|mercado|supermercado|pizza|hamburguesa|pan|tacos|bebida)\b/i.test(lower)) categoryId = 'comida';
        else if (/\b(transporte|transportes|uber|didi|indrive|taxi|bus|metro|transmilenio|gasolina|pasaje|peaje)\b/i.test(lower)) categoryId = 'transportes';
        else if (/\b(gym|gimnasio|entreno|prote[ií]na|suplemento|smartfit)\b/i.test(lower)) categoryId = 'gym';
        else if (/\b(cuota|pr[eé]stamo|inter[eé]s|pago tarjeta)\b/i.test(lower)) categoryId = 'credito';
      }
      let account = db.accounts[0];
      if (/\b(efectivo|cash)\b/i.test(lower)) account = db.accounts.find((a) => a.type === 'efectivo') || account;
      else if (/\b(cr[eé]dito|tarjeta de cr[eé]dito|tc)\b/i.test(lower)) account = db.accounts.find((a) => a.type === 'credito') || account;
      const cat = db.categories.find((c) => c.id === categoryId) || db.categories[0];
      const res = addTransaction({ type: isIncome ? 'ingreso' : 'gasto', amount, categoryId: cat.id, accountId: account.id, description: text, source: 'telegram' });
      return sendTelegramMessage(msg.chat.id, `✅ Listo *Dani*, ${isIncome ? 'ingreso' : 'gasto'} registrado:\n${cat.icon} *${cat.name}*: *${formatMoney(amount)}*\n${account.icon} ${account.name} (Saldo: ${formatMoney(res.account.balance)})\n📝 ${text}`);
    }
  }
}

let updateOffset = 0;
async function pollUpdates() {
  while (true) {
    try {
      const updates = await tgApi('getUpdates', { offset: updateOffset, timeout: 20, allowed_updates: ['message'] });
      for (const upd of updates) { updateOffset = upd.update_id + 1; if (upd.message) await handleMessage(upd.message); }
    } catch { await new Promise((r) => setTimeout(r, 3000)); }
  }
}

if (cron.validate(DAILY_SUMMARY_CRON)) { cron.schedule(DAILY_SUMMARY_CRON, () => { if (ALLOWED_TELEGRAM_ID) sendTelegramMessage(ALLOWED_TELEGRAM_ID, `🌙 *Resumen diario*\n\n${formatSummaryMessage()}`); }, { timezone: TIMEZONE }); }
app.listen(PORT, () => { console.log(`🚀 Bot escuchando en puerto ${PORT}`); pollUpdates(); });
