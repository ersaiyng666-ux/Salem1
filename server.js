const express = require('express');
const fs = require('fs');
const path = require('path');

const { TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID } = process.env;
const ORIGIN = process.env.ALLOWED_ORIGIN || 'https://ersaiyng666-ux.github.io';
const PORT = process.env.PORT || 3000;

// Цены берём из index.html на сервере, а не из запроса покупателя
const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const match = html.match(/const goods=(\[.*?\]);/s);
if (!match) throw new Error('В index.html не найден список товаров');
const goods = new Map(JSON.parse(match[1]).map(g => [g.id, g]));

const app = express();
app.set('trust proxy', 1);

app.use((req, res, next) => {
  res.set({
    'Access-Control-Allow-Origin': ORIGIN,
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS'
  });
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
app.use(express.json({ limit: '10kb' }));

app.get('/health', (req, res) => res.json({ ok: true }));

// Защита от спама: не больше 5 заказов за 10 минут с одного адреса
const hits = new Map();
function tooMany(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter(t => now - t < 600000);
  if (list.length >= 5) return true;
  list.push(now);
  hits.set(ip, list);
  if (hits.size > 5000) hits.clear();
  return false;
}

const clean = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const bad = (res, error, code = 400) => res.status(code).json({ ok: false, error });

app.post('/order', async (req, res) => {
  if (req.get('origin') !== ORIGIN) return bad(res, 'Запрос отклонён', 403);
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) return bad(res, 'Приём заказов не настроен', 503);

  const body = req.body || {};
  const name = clean(body.name, 60);
  const phone = clean(body.phone, 20);
  const address = clean(body.address, 200);
  const comment = clean(body.comment, 300);
  const items = body.items;

  if (name.length < 2) return bad(res, 'Укажите имя');
  if (!/^\+?[\d\s()-]{10,20}$/.test(phone)) return bad(res, 'Проверьте номер телефона');
  if (address.length < 3) return bad(res, 'Укажите адрес или напишите «самовывоз»');
  if (!Array.isArray(items) || !items.length || items.length > 45) return bad(res, 'Проверьте корзину (до 45 позиций)');

  let total = 0;
  const lines = [];
  for (const item of items) {
    const g = goods.get(String(item?.id));
    const q = Number(item?.q);
    if (!g || !Number.isInteger(q) || q < 1 || q > 99) return bad(res, 'Обновите страницу и соберите корзину заново');
    total += g.p * q;
    lines.push(`• ${g.t} — ${q} ${g.u || 'шт.'} = ${g.p * q} ₸`);
  }

  if (tooMany(req.ip)) return bad(res, 'Слишком много заказов. Позвоните в магазин', 429);

  const number = Date.now().toString(36).slice(-6).toUpperCase();
  const text = [
    `🛒 Новый заказ №${number}`,
    `Имя: ${name}`,
    `Телефон: ${phone}`,
    `Адрес: ${address}`,
    comment && `Комментарий: ${comment}`,
    '',
    ...lines,
    '',
    `Итого по товарам: ${total} ₸`
  ].filter(x => x !== '').join('\n');

  try {
    const r = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: TELEGRAM_CHAT_ID, text }),
      signal: AbortSignal.timeout(10000)
    });
    if (!r.ok) throw new Error(`Telegram ответил ${r.status}`);
    res.json({ ok: true, number, total });
  } catch (e) {
    console.error('Ошибка отправки:', e.name, e.message.replaceAll(TELEGRAM_BOT_TOKEN, '***'));
    bad(res, 'Не удалось отправить заказ. Позвоните в магазин', 502);
  }
});

app.listen(PORT, () => console.log(`Сервер запущен, порт ${PORT}, товаров: ${goods.size}`));
