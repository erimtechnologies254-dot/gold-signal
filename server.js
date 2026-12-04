'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { analyze } = require('./engine');

const env = process.env;
const PORT = +env.PORT || 3000, PROVIDER = env.DATA_PROVIDER || 'twelvedata', SYMBOL = env.SYMBOL || 'XAU/USD';
const cfg = { tz: +(env.TZ_OFFSET || 3) };
if (env.MIN_SCORE) cfg.minScore = +env.MIN_SCORE;
const BAR = 300000;

let candles = [], result = null, lastErr = null, lastUpdate = 0, lastAttempt = 0, gap = 20000;
const seen = new Map(); let seeded = false;

// ---------- data providers ----------
async function twelveData() {
  if (!env.TWELVEDATA_KEY) throw new Error('TWELVEDATA_KEY is not set');
  const url = `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(SYMBOL)}&interval=5min&outputsize=3000&timezone=UTC&apikey=${env.TWELVEDATA_KEY}`;
  const r = await fetch(url), j = await r.json();
  if (j.status === 'error' || !j.values) throw new Error(j.message || 'Bad response from Twelve Data');
  return j.values.reverse().map((v) => ({ t: Date.parse(v.datetime.replace(' ', 'T') + 'Z'), o: +v.open, h: +v.high, l: +v.low, cl: +v.close }));
}
function mock() { // synthetic random-walk gold, only for trying the dashboard
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const end = Math.floor(Date.now() / BAR) * BAR, out = []; let p = 2650;
  for (let t = end - 3000 * BAR; t < end; t += BAR) {
    const hr = new Date(t).getUTCHours(), vol = hr >= 7 && hr < 16 ? 1.6 : 0.6, o = p, d = (rnd() - 0.5) * 2 * vol * 1.2;
    p = o + d; out.push({ t, o, h: Math.max(o, p) + rnd() * vol * 0.6, l: Math.min(o, p) - rnd() * vol * 0.6, cl: p });
  }
  return out;
}
async function getCandles() {
  const all = PROVIDER === 'mock' ? mock() : await twelveData();
  return all.filter((c) => c.t + BAR <= Date.now()); // drop the in-progress bar
}

// ---------- telegram ----------
async function telegram(text) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return;
  try {
    await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text }),
    });
  } catch (e) { console.error('telegram error', e.message); }
}
const f2 = (x) => x.toFixed(2);
function notify(res) {
  for (const s of res.signals) {
    const prev = seen.get(s.id);
    if (prev === s.status) continue;
    seen.set(s.id, s.status);
    if (!seeded) continue; // do not replay history on boot
    if (!prev) {
      telegram(`${s.dir === 1 ? '🟢 BUY' : '🔴 SELL'} XAUUSD | Setup ${s.setup} ${s.name} | ${s.session} | Score ${s.score}/9\n` +
        `Entry ${f2(s.entry)}${s.setup === 'A' ? ' (limit)' : ' (market)'} | SL ${f2(s.sl)}\nTP1 ${f2(s.tp1)} | TP2 ${f2(s.tp2)} | TP3 ${f2(s.tp3)}\n\n` +
        s.lines.map((l) => `${l.ok ? '✔' : '✘'} ${l.text}`).join('\n') + `\n\n${s.fib}`);
    } else if (s.status === 'filled') telegram(`▶ XAUUSD ${s.dir === 1 ? 'BUY' : 'SELL'} limit filled @ ${f2(s.entry)}`);
    else if (s.status === 'tp1') telegram(`✅ XAUUSD TP1 hit @ ${f2(s.tp1)}`);
    else if (s.status === 'sl') telegram(`❌ XAUUSD stop hit @ ${f2(s.sl)}`);
  }
  seeded = true;
}

// ---------- refresh loop ----------
async function refresh() {
  lastAttempt = Date.now();
  try {
    const before = candles.length ? candles[candles.length - 1].t : 0;
    candles = await getCandles();
    result = analyze(candles, cfg);
    if (result && !result.error) notify(result);
    lastErr = result && result.error ? result.error : null;
    lastUpdate = Date.now();
    gap = candles.length && candles[candles.length - 1].t > before ? 20000 : 300000; // back off when market is closed
  } catch (e) { lastErr = e.message; gap = 60000; console.error('refresh error:', e.message); }
}
setInterval(() => {
  const now = Date.now(), due = Math.floor(now / BAR) * BAR + 5000;
  const lastBar = candles.length ? candles[candles.length - 1].t : 0;
  if (now - lastAttempt >= gap && (!lastBar || (lastBar + BAR < Math.floor(now / BAR) * BAR && now >= due))) refresh();
}, 10000);
refresh();

// ---------- http ----------
const indexHtml = () => fs.readFileSync(path.join(__dirname, 'public', 'index.html'));
function authed(req) {
  if (!env.AUTH_USER || !env.AUTH_PASS) return true;
  const h = req.headers.authorization || '';
  return h.startsWith('Basic ') && Buffer.from(h.slice(6), 'base64').toString() === `${env.AUTH_USER}:${env.AUTH_PASS}`;
}
http.createServer((req, res) => {
  if (req.url === '/healthz') { res.end('ok'); return; }
  if (!authed(req)) { res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="XAU signals"' }); res.end('Auth required'); return; }
  if (req.url.startsWith('/api/state')) {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ provider: PROVIDER, symbol: SYMBOL, tz: cfg.tz, error: lastErr, updated: lastUpdate, ...(result || {}), candles: candles.slice(-400) }));
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(indexHtml());
}).listen(PORT, () => console.log(`XAU signals running on :${PORT} (provider=${PROVIDER})`));
