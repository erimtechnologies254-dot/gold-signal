# XAUUSD Session + Liquidity + Fib Signals (web app)

A small Node.js service (no npm dependencies, Node 18+) that:
- pulls 5-minute XAUUSD candles from Twelve Data once per new bar,
- marks the Asian range (03:00-10:00 UTC+3), PDH/PDL and the London range,
- detects **Setup A** (liquidity sweep -> market structure shift -> 0.705 fib limit entry inside the 0.618-0.786 OTE zone) and **Setup B** (breakout + retest) during the London (10:00-13:30) and New York (15:30-18:30) kill zones,
- scores each setup out of 9 and **explains every signal** with a checklist of reasons,
- serves a live dashboard (chart, levels, session analysis, signals, stats) and sends Telegram alerts.

## Run locally
    cp .env.example .env     # then export the variables, or just:
    DATA_PROVIDER=mock node server.js        # synthetic data, to see the UI
    TWELVEDATA_KEY=xxxx node server.js       # real data
Open http://localhost:3000. Run `node test.js` for an engine smoke test.

## Deploy (Render, free tier works)
1. Push this folder to a GitHub repo.
2. Render -> New -> Web Service -> pick the repo (it detects the Dockerfile / render.yaml).
3. Add the environment variables: `TWELVEDATA_KEY`, and set `AUTH_USER` / `AUTH_PASS` so the public URL is password protected.
4. Deploy. Your dashboard is at `https://<name>.onrender.com`.

Railway, Fly.io, a VPS (`docker build -t xau . && docker run -p 3000:3000 --env-file .env xau`) or any Node host also work.
Free Render services sleep when idle: use a free uptime pinger on `/healthz` (or a paid instance) if you want 24/5 alerts.

## Telegram alerts
Create a bot with @BotFather, copy the token, message the bot once, then get your chat id from
`https://api.telegram.org/bot<TOKEN>/getUpdates`. Set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`.
You get a message when a setup is armed (with the full explanation), when the limit is filled, and on TP1 / SL.

## Data notes
- Twelve Data free plan: 800 calls/day, 8/min. This app uses about 1 call per 5 minutes while the market is open.
  Confirm `XAU/USD` is included in your plan. To use another provider, replace `twelveData()` in `server.js`
  (it only has to return `[{t, o, h, l, cl}]`, oldest first, `t` in ms UTC).
- Daily levels (PDH/PDL) use the UTC+3 calendar day, so they can differ slightly from your broker's daily candle.
- Session times are fixed UTC+3 and match London/NY winter hours. When London/NY change clocks (late March / late October)
  edit the `DEF` windows in `engine.js` by one hour.

## Caveats
- Outcomes are tracked to TP1 or SL only (SL wins if both occur in one candle). Treat the stats as a rough guide and
  backtest properly before trading real money.
- Signals are on closed candles, so entries are never repainted but arrive after the bar closes.
- Educational tool, not financial advice.
