'use strict';
// Signal engine: Asian range + London/NY kill zones, liquidity sweeps, MSS, fib entries, scoring, explanations.
// Pure function: analyze(candles5m, cfg) re-plays the candles and returns signals, levels and status.
const DEF = {
  tz: 3,                                   // hours from UTC
  asian: [180, 600], london: [600, 810], ny: [930, 1110], news: [985, 1000], // minutes of local day
  minScore: 6, ctExtra: 1, sweepLook: 6, structLook: 10, mssWait: 20, entryWait: 30, retestWait: 20,
  dispMult: 0.8, slBuf: 0.5, minRR: 2, maxRiskAtr: 4,
  fibEntry: 0.705, fibLo: 0.618, fibHi: 0.786, fibExt: 0.272,
  maxPerSess: 2, maxLossDay: 2, enableA: true, enableB: true,
};
const f2 = (x) => (x == null || isNaN(x) ? 'n/a' : x.toFixed(2));
const L = (ok, text) => ({ ok, text });

function ema(arr, p) { const k = 2 / (p + 1); let e = null; return arr.map((v) => (e = e === null ? v : v * k + e * (1 - k))); }
function atrArr(c, p = 14) {
  const out = new Array(c.length).fill(null); let prev = null;
  for (let i = 1; i < c.length; i++) {
    const tr = Math.max(c[i].h - c[i].l, Math.abs(c[i].h - c[i - 1].cl), Math.abs(c[i].l - c[i - 1].cl));
    prev = prev === null ? tr : (prev * (p - 1) + tr) / p; out[i] = prev;
  }
  return out;
}

function analyze(c, user = {}) {
  const cfg = { ...DEF, ...user }, n = c.length;
  if (n < 120) return { error: 'Not enough candles yet' };
  const off = cfg.tz * 3600000, H4 = 14400000;
  const minOf = (t) => Math.floor(((t + off) % 86400000) / 60000);
  const dayOf = (t) => Math.floor((t + off) / 86400000);
  const inR = (m, r) => m >= r[0] && m < r[1];
  const atr = atrArr(c);

  // H4 bias from completed H4 buckets
  const bm = new Map(); for (const b of c) bm.set(Math.floor(b.t / H4), b.cl);
  const keys = [...bm.keys()].sort((a, b) => a - b), closes = keys.map((k) => bm.get(k));
  const e21 = ema(closes, 21), e50 = ema(closes, 50), kIdx = new Map(keys.map((k, i) => [k, i]));
  const biasAt = (t, price) => {
    const i = kIdx.get(Math.floor(t / H4)); if (!i) return 0;
    return e21[i - 1] > e50[i - 1] && price > e50[i - 1] ? 1 : e21[i - 1] < e50[i - 1] && price < e50[i - 1] ? -1 : 0;
  };
  // previous-day high/low (local day)
  const dhl = new Map();
  for (const b of c) { const d = dayOf(b.t), v = dhl.get(d); if (!v) dhl.set(d, { h: b.h, l: b.l }); else { v.h = Math.max(v.h, b.h); v.l = Math.min(v.l, b.l); } }
  const dKeys = [...dhl.keys()].sort((a, b) => a - b), dIdx = new Map(dKeys.map((k, i) => [k, i]));

  const hiN = (i, len) => { let v = -Infinity; for (let j = Math.max(0, i - len + 1); j <= i; j++) v = Math.max(v, c[j].h); return v; };
  const loN = (i, len) => { let v = Infinity; for (let j = Math.max(0, i - len + 1); j <= i; j++) v = Math.min(v, c[j].l); return v; };
  const bearFvg = (i) => c[i].h < c[i - 2].l || c[i - 1].h < c[i - 3].l;
  const bullFvg = (i) => c[i].l > c[i - 2].h || c[i - 1].l > c[i - 3].h;
  const dispAt = (i) => { const b = c[i], bd = Math.abs(b.cl - b.o), rg = b.h - b.l; return rg > 0 && atr[i] && bd >= cfg.dispMult * atr[i] && bd >= 0.6 * rg; };

  let aHi = null, aLo = null, lonHi = null, lonLo = null, avgRng = null, ratio = null, dayActive = false;
  let pA = false, pL = false, pN = false;
  let st = { stage: 0, dir: 0, setup: '', src: '', srcLvl: 0, sweepExt: 0, msLvl: 0, legExt: 0, refHi: 0, refLo: 0, bar: 0, fvg: false };
  let sigCount = 0, dayLoss = 0, wins = 0, losses = 0, netR = 0, cur = null;
  const sigs = [];

  for (let i = 3; i < n; i++) {
    const b = c[i], m = minOf(b.t), day = dayOf(b.t), wd = new Date(b.t + off).getUTCDay(), wk = wd >= 1 && wd <= 5;
    const inA = wk && inR(m, cfg.asian), inL = wk && inR(m, cfg.london), inN = wk && inR(m, cfg.ny), news = wk && inR(m, cfg.news);
    const inKZ = inL || inN, newA = inA && !pA, aEnd = !inA && pA, newL = inL && !pL, newN = inN && !pN, nyEnd = !inN && pN;
    pA = inA; pL = inL; pN = inN;

    if (newA) { aHi = b.h; aLo = b.l; lonHi = lonLo = null; dayActive = true; }
    else if (inA) { aHi = Math.max(aHi, b.h); aLo = Math.min(aLo, b.l); }
    if (aEnd && aHi != null) { const r = aHi - aLo; ratio = avgRng == null ? null : r / avgRng; avgRng = avgRng == null ? r : avgRng + (r - avgRng) * (2 / 15); }
    if (newL) { lonHi = b.h; lonLo = b.l; } else if (inL) { lonHi = Math.max(lonHi, b.h); lonLo = Math.min(lonLo, b.l); }
    if (nyEnd) dayActive = false;

    if (newA) { if (st.stage >= 2 && cur && cur.status === 'filled') cur.status = 'expired'; st.stage = 0; dayLoss = 0; }
    if (newL || newN) sigCount = 0;
    if (st.stage >= 1 && st.stage <= 3 && !inKZ) { if (cur && st.stage === 2) cur.status = 'expired'; st.stage = 0; }

    const bias = biasAt(b.t, b.cl), biasTxt = bias === 1 ? 'Bullish' : bias === -1 ? 'Bearish' : 'Neutral';
    const sessName = inL ? 'London' : inN ? 'New York' : inA ? 'Asian' : 'Off-session';
    const pd = dIdx.get(day) > 0 ? dhl.get(dKeys[dIdx.get(day) - 1]) : null;
    const pdh = pd ? pd.h : null, pdl = pd ? pd.l : null;
    const dir = st.dir;

    // ---- live trade outcome (to TP1 / SL; SL wins if both in one bar) ----
    if (st.stage === 4 && cur) {
      const sl = dir === 1 ? b.l <= cur.sl : b.h >= cur.sl;
      const tp = !sl && (dir === 1 ? b.h >= cur.tp1 : b.l <= cur.tp1);
      if (sl) { losses++; dayLoss++; netR -= 1; cur.status = 'sl'; cur.closeT = b.t; st.stage = 0; }
      else if (tp) { wins++; netR += cur.rr1; cur.status = 'tp1'; cur.closeT = b.t; st.stage = 0; }
    }
    // ---- stage 2: waiting for fib entry ----
    if (st.stage === 2 && cur) {
      const expired = i - st.bar > cfg.entryWait;
      const invalid = dir === -1 ? b.h > cur.sl : b.l < cur.sl;
      const touched = dir === -1 ? b.h >= cur.entry : b.l <= cur.entry;
      if (invalid || expired) { cur.status = 'expired'; st.stage = 0; }
      else if (touched) { st.stage = 4; cur.status = 'filled'; cur.fillT = b.t; }
    }
    // ---- stage 1: sweep seen, waiting for MSS ----
    if (st.stage === 1) {
      if (dir === -1) { st.legExt = Math.min(st.legExt, b.l); st.sweepExt = Math.max(st.sweepExt, b.h); }
      else { st.legExt = Math.max(st.legExt, b.h); st.sweepExt = Math.min(st.sweepExt, b.l); }
      const mss = dir === -1 ? b.cl < st.msLvl : b.cl > st.msLvl;
      if (i - st.bar > cfg.mssWait) st.stage = 0;
      else if (mss && i > st.bar) {
        const legHi = dir === -1 ? st.sweepExt : st.legExt, legLo = dir === -1 ? st.legExt : st.sweepExt, leg = legHi - legLo;
        const e = dir === -1 ? legLo + leg * cfg.fibEntry : legHi - leg * cfg.fibEntry;
        const z1 = dir === -1 ? legLo + leg * cfg.fibLo : legHi - leg * cfg.fibLo;
        const z2 = dir === -1 ? legLo + leg * cfg.fibHi : legHi - leg * cfg.fibHi;
        const s = dir === -1 ? st.sweepExt + cfg.slBuf : st.sweepExt - cfg.slBuf;
        const risk = Math.abs(e - s), mid = (st.refHi + st.refLo) / 2, rng = st.refHi - st.refLo;
        let t1, t2, t3;
        if (dir === -1) {
          t1 = mid < e - risk ? mid : e - 1.5 * risk; t2 = st.refLo < t1 ? st.refLo : e - 2.5 * risk;
          t3 = st.refLo - rng * cfg.fibExt < t2 ? st.refLo - rng * cfg.fibExt : e - 3.5 * risk;
        } else {
          t1 = mid > e + risk ? mid : e + 1.5 * risk; t2 = st.refHi > t1 ? st.refHi : e + 2.5 * risk;
          t3 = st.refHi + rng * cfg.fibExt > t2 ? st.refHi + rng * cfg.fibExt : e + 3.5 * risk;
        }
        const r1 = risk > 0 ? Math.abs(t1 - e) / risk : 0, r2 = risk > 0 ? Math.abs(t2 - e) / risk : 0;
        const disp = dispAt(i), fvg = dir === -1 ? bearFvg(i) : bullFvg(i), aligned = bias === dir, counter = bias === -dir;
        const prem = dir === -1 ? e > mid : e < mid, rrOk = r2 >= cfg.minRR, rOk = ratio == null || (ratio >= 0.4 && ratio <= 1.5);
        const sc = 3 + disp + fvg + aligned + prem + rrOk + rOk, need = cfg.minScore + (counter ? cfg.ctExtra : 0);
        const allowed = sc >= need && risk > 0 && risk <= cfg.maxRiskAtr * atr[i] && sigCount < cfg.maxPerSess && dayLoss < cfg.maxLossDay && !news;
        if (allowed) {
          const bx = (Math.abs(b.cl - b.o) / atr[i]).toFixed(1);
          const lines = [
            L(true, `Liquidity: swept ${st.src} @ ${f2(st.srcLvl)} (wick to ${f2(st.sweepExt)}) and closed back inside`),
            L(true, `Structure shift: closed ${dir === -1 ? 'below' : 'above'} ${f2(st.msLvl)}`),
            L(disp, disp ? `Displacement candle (${bx}x ATR)` : `Weak displacement (${bx}x ATR)`),
            L(fvg, fvg ? 'Fair value gap left by the move' : 'No clear fair value gap'),
            L(true, `Inside ${sessName} kill zone`),
            L(aligned, aligned ? `With H4 bias (${biasTxt})` : counter ? `Counter-trend vs H4 bias (${biasTxt}), stricter score applied` : 'H4 bias neutral'),
            L(prem, dir === -1 ? (prem ? 'Selling from premium (above range midpoint)' : 'Sell entry is below range midpoint') : (prem ? 'Buying from discount (below range midpoint)' : 'Buy entry is above range midpoint')),
            L(rrOk, `R:R to TP2 = ${r2.toFixed(1)}`),
            L(rOk, ratio == null ? 'Asian range filter (not enough history)' : `Asian range ${rOk ? 'normal' : 'abnormal'} (${ratio.toFixed(1)}x avg)`),
          ];
          cur = { id: `A${dir}-${b.t}`, setup: 'A', name: 'Sweep + reversal', dir, session: sessName, t: b.t, score: sc, need, entry: e, sl: s, tp1: t1, tp2: t2, tp3: t3, rr1: r1, rr2: r2,
            ote: [z1, z2], status: 'pending', src: st.src, lines,
            fib: `Entry at ${cfg.fibEntry} fib of the displacement leg (OTE ${f2(z1)} - ${f2(z2)}). TP1 range midpoint, TP2 opposite-side liquidity, TP3 ${cfg.fibExt} range extension.` };
          sigs.push(cur); sigCount++; st.stage = 2; st.bar = i;
        } else st.stage = 0;
      }
    }
    // ---- stage 3: breakout seen, waiting for retest ----
    if (st.stage === 3) {
      const expired = i - st.bar > cfg.retestWait, failed = dir === 1 ? b.cl < st.srcLvl : b.cl > st.srcLvl;
      const tol = 0.1 * atr[i];
      const rt = dir === 1 ? b.l <= st.srcLvl + tol && b.cl > st.srcLvl && b.cl > b.o : b.h >= st.srcLvl - tol && b.cl < st.srcLvl && b.cl < b.o;
      if (failed || expired) st.stage = 0;
      else if (rt && i > st.bar) {
        const e = b.cl, s = dir === 1 ? b.l - cfg.slBuf : b.h + cfg.slBuf, risk = Math.abs(e - s), rng = aHi - aLo;
        const x = dir === 1 ? (k) => aLo + rng * k : (k) => aHi - rng * k, pick = dir === 1 ? Math.max : Math.min;
        const t1 = pick(x(1.272), e + dir * 1.5 * risk), t2 = pick(x(1.618), e + dir * 2.5 * risk), t3 = pick(x(2.0), e + dir * 3.5 * risk);
        const r1 = risk > 0 ? Math.abs(t1 - e) / risk : 0, r2 = risk > 0 ? Math.abs(t2 - e) / risk : 0, cr = b.h - b.l;
        const aligned = bias === dir, counter = bias === -dir, tight = ratio != null && ratio <= 1.0, rrOk = r2 >= cfg.minRR;
        const clear = dir === 1 ? !(pdh != null && pdh > e && pdh < t1) : !(pdl != null && pdl < e && pdl > t1);
        const wick = cr > 0 && (dir === 1 ? Math.min(b.o, b.cl) - b.l >= 0.4 * cr : b.h - Math.max(b.o, b.cl) >= 0.4 * cr);
        const sc = 3 + st.fvg + aligned + tight + rrOk + clear + wick, need = cfg.minScore + (counter ? cfg.ctExtra : 0);
        const allowed = sc >= need && risk > 0 && risk <= cfg.maxRiskAtr * atr[i] && sigCount < cfg.maxPerSess && dayLoss < cfg.maxLossDay && !news;
        if (allowed) {
          const lines = [
            L(true, `Clean break: displacement candle closed ${dir === 1 ? 'above' : 'below'} ${st.src} @ ${f2(st.srcLvl)}`),
            L(true, 'Retest: price returned to the broken level and held (confirmation candle)'),
            L(true, `Inside ${sessName} kill zone`),
            L(st.fvg, st.fvg ? 'Fair value gap on the breakout (momentum)' : 'No fair value gap on the breakout'),
            L(aligned, aligned ? `With H4 bias (${biasTxt})` : counter ? `Counter-trend vs H4 bias (${biasTxt}), stricter score applied` : 'H4 bias neutral'),
            L(tight, tight ? `Tight Asian range (${ratio.toFixed(1)}x avg), coiled for expansion` : 'Asian range not tight'),
            L(rrOk, `R:R to TP2 = ${r2.toFixed(1)}`),
            L(clear, clear ? 'Path to TP1 not blocked by PDH/PDL' : 'PDH/PDL sits between entry and TP1'),
            L(wick, wick ? 'Rejection wick on the retest candle' : 'No strong rejection wick'),
          ];
          cur = { id: `B${dir}-${b.t}`, setup: 'B', name: 'Breakout + retest', dir, session: sessName, t: b.t, score: sc, need, entry: e, sl: s, tp1: t1, tp2: t2, tp3: t3, rr1: r1, rr2: r2,
            status: 'filled', fillT: b.t, src: st.src, lines, fib: 'Market entry at retest close. Targets: 1.272 / 1.618 / 2.0 extensions of the Asian range.' };
          sigs.push(cur); sigCount++; st.stage = 4;
        } else st.stage = 0;
      }
    }
    // ---- stage 0: look for a new sweep / breakout ----
    if (st.stage === 0 && inKZ && aHi != null && !inA && sigCount < cfg.maxPerSess && dayLoss < cfg.maxLossDay && !news) {
      const hh = hiN(i, cfg.sweepLook), ll = loN(i, cfg.sweepLook);
      let hiL = null, hiS = '', loL = null, loS = '';
      if (inN && lonHi != null && hh > lonHi && b.cl < lonHi) { hiL = lonHi; hiS = 'London High'; }
      else if (hh > aHi && b.cl < aHi) { hiL = aHi; hiS = 'Asian High'; }
      else if (pdh != null && hh > pdh && b.cl < pdh) { hiL = pdh; hiS = 'PDH'; }
      if (inN && lonLo != null && ll < lonLo && b.cl > lonLo) { loL = lonLo; loS = 'London Low'; }
      else if (ll < aLo && b.cl > aLo) { loL = aLo; loS = 'Asian Low'; }
      else if (pdl != null && ll < pdl && b.cl > pdl) { loL = pdl; loS = 'PDL'; }
      if (cfg.enableA && hiL != null) st = { ...st, stage: 1, dir: -1, setup: 'A', src: hiS, srcLvl: hiL, sweepExt: hh, msLvl: loN(i, cfg.structLook), legExt: b.l, refHi: hiS === 'London High' ? lonHi : aHi, refLo: hiS === 'London High' ? lonLo : aLo, bar: i };
      else if (cfg.enableA && loL != null) st = { ...st, stage: 1, dir: 1, setup: 'A', src: loS, srcLvl: loL, sweepExt: ll, msLvl: hiN(i, cfg.structLook), legExt: b.h, refHi: loS === 'London Low' ? lonHi : aHi, refLo: loS === 'London Low' ? lonLo : aLo, bar: i };
      else if (cfg.enableB && dispAt(i) && b.cl > aHi && c[i - 1].cl <= aHi) st = { ...st, stage: 3, dir: 1, setup: 'B', src: 'Asian High', srcLvl: aHi, fvg: bullFvg(i), bar: i };
      else if (cfg.enableB && dispAt(i) && b.cl < aLo && c[i - 1].cl >= aLo) st = { ...st, stage: 3, dir: -1, setup: 'B', src: 'Asian Low', srcLvl: aLo, fvg: bearFvg(i), bar: i };
    }

    if (i === n - 1) {
      const rng = aHi != null ? aHi - aLo : null, midA = aHi != null ? (aHi + aLo) / 2 : null;
      let status;
      if (st.stage === 0) status = inA ? 'Asian range is building, no trading yet.' : inKZ ? 'Scanning for a liquidity sweep or range breakout.' : 'Outside kill zones, no signals.';
      else if (st.stage === 1) status = `Swept ${st.src}. Waiting for a structure shift (MSS) back ${dir === -1 ? 'down' : 'up'}.`;
      else if (st.stage === 2) status = `Setup armed. Waiting for price to tag the fib entry ${f2(cur.entry)}.`;
      else if (st.stage === 3) status = `Broke ${st.src}. Waiting for retest + confirmation candle.`;
      else status = `Trade live (${dir === 1 ? 'BUY' : 'SELL'}) entry ${f2(cur.entry)} | SL ${f2(cur.sl)} | TP1 ${f2(cur.tp1)}`;
      if (news && st.stage === 0) status += ' News blackout active.';
      if (dayLoss >= cfg.maxLossDay) status += ' Daily loss limit reached.';
      const pos = aHi == null ? null : b.cl > aHi ? 'ABOVE the range (upside liquidity taken / breakout)' : b.cl < aLo ? 'BELOW the range (downside liquidity taken / breakout)' : b.cl > midA ? 'inside the range, PREMIUM half (favours sells)' : 'inside the range, DISCOUNT half (favours buys)';
      const sa = [];
      if (aHi != null) {
        sa.push(`Asian range ${f2(aLo)} - ${f2(aHi)} (${f2(rng)} pts${ratio != null ? `, ${ratio.toFixed(1)}x avg` : ''})`);
        sa.push(`Price is ${pos}`);
      } else sa.push('Waiting for the Asian session to build a range.');
      sa.push(`H4 bias: ${biasTxt}`);
      if (pdh != null) sa.push(`PDH ${f2(pdh)} | PDL ${f2(pdl)}`);
      if (lonHi != null) sa.push(`London range ${f2(lonLo)} - ${f2(lonHi)}`);
      return {
        session: sessName, bias: biasTxt, price: b.cl, lastBar: b.t, stage: st.stage, status, sessionAnalysis: sa,
        levels: { aHi, aLo, mid: midA, pdh, pdl, lonHi, lonLo, extUp: rng != null ? aHi + rng * cfg.fibExt : null, extDn: rng != null ? aLo - rng * cfg.fibExt : null },
        active: st.stage >= 2 ? cur : null,
        stats: { wins, losses, netR: +netR.toFixed(2), winRate: wins + losses ? +(100 * wins / (wins + losses)).toFixed(0) : null },
        signals: sigs.slice(-40).reverse(),
      };
    }
  }
}
module.exports = { analyze, DEF };
