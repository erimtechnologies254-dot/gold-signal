const { analyze } = require('./engine');
let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const BAR = 300000, start = Date.UTC(2026, 10, 2), c = []; let p = 2650;
for (let t = start; t < start + 20 * 86400000; t += BAR) {
  const wd = new Date(t).getUTCDay(); if (wd === 0 || wd === 6) continue;
  const hr = new Date(t).getUTCHours(), vol = hr >= 7 && hr < 16 ? 2.2 : 0.7, o = p; p = o + (rnd() - 0.5) * 2 * vol * 1.3;
  c.push({ t, o, h: Math.max(o, p) + rnd() * vol, l: Math.min(o, p) - rnd() * vol, cl: p });
}
const r = analyze(c, { tz: 3 });
console.log('status:', r.status, '| session:', r.session, '| bias:', r.bias);
console.log('stats:', r.stats, '| signals:', r.signals.length);
for (const s of r.signals.slice(0, 3)) console.log(s.setup, s.dir, s.score + '/' + s.need, s.status, s.entry.toFixed(2), s.lines.length + ' reasons');
if (r.signals.length) console.log('\nSample:\n' + r.signals[0].lines.map((l) => (l.ok ? '✔ ' : '✘ ') + l.text).join('\n'));
