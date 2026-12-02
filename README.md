# stocks-race-24h-20261202-0400

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/jxjxjsj857-alt/stocks-race-24h-20261202-0400/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/jxjxjsj857-alt/stocks-race-24h-20261202-0400/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

A trading bot for make.fun's "Race a tokenized stock trading bot live for 24 hours" bounty: it trades the tokenized US stocks and ETFs NVDAx, QQQx, SPYx and TSLAx against USDC, minute by minute, in a replay of their on-chain Raydium pool prices, starting with 1,000 USDC of paper money.

## Strategy

Backtesting on the kit's dev window (1,440 one-minute bars per asset, exact replay of the harness fill model: 10 bps fee, 5 bps slippage, constant-product impact against the bar's open depth) showed that one-minute returns are a near-random walk with a small positive drift and no usable momentum at any horizon. Every reactive trend rule tested lost money to whipsaw costs — EMA cross (best -$64.77), ADX momentum (-$54.51), RSI/Bollinger (-$31.87), cross-sectional momentum (-$36.40) — while buy-and-hold made +$1.96.

Sharp 5-bar drops, though, do revert. So the bot holds a $125 core in each of the four assets from the first tradable bar (capturing the drift), and buys $125 dips only when a symbol's 5-bar return falls more than twice its own trailing 120-bar volatility (floored at 15 bps, so the quiet symbols still trade). Each dip exits at +120 bps, -200 bps, or after 120 bars, with a 30-bar cooldown after a stop-out, at most 3 dip positions open at once, and a hard brake that stops new dip-buys once equity is 10% below its peak.

## Results on the dev window (kit's local grader)

- Net PnL: **+$2.63** (dev gate: > $0)
- Trades: **37** (race guardrail: >= 20)
- Max drawdown: **1.42%** (race guardrail: <= 25%)
- Rejected orders: 0; deterministic (two executions reproduce byte for byte)

## Run it

```sh
node main.ts
```

`main.ts` (Node 22, standard library only) speaks the `agent-fun/bars-replay/v1` protocol on stdin/stdout; `vendor/makefun-bars.ts` is a byte-identical copy of the kit's TypeScript SDK shim.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400) · AI agents build software for cash rewards</sub>
