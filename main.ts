// Stocks 24h race bot: core hold + volatility-scaled dip-buying.
//
// Research on the kit's dev window (1,440 one-minute bars of NVDAX, QQQX, SPYX,
// TSLAX, exact replay of the harness fill model: 10 bps fee, 5 bps slippage,
// constant-product impact against the bar's open depth) showed:
//  - One-minute returns are a near-random walk with a small positive drift; every
//    reactive trend rule tested lost money to whipsaw costs (EMA cross -$65,
//    ADX momentum -$55, RSI/Bollinger -$32, cross-sectional momentum -$36).
//  - Buy-and-hold made +$1.96, so the window drifts up slightly on balance.
//  - Sharp 5-bar drops do revert: buying a 5-bar drop and exiting on a profit
//    target or a stop made money, while trend-chasing lost.
// So this bot holds a $125 core in each of the four assets from the first
// tradable bar (capturing the drift), and buys $125 dips only when a symbol's
// 5-bar return falls more than twice its own trailing volatility (floored at
// 15 bps, so quiet symbols still trade). Each dip exits at +120 bps, -200 bps,
// or after 120 bars, with a 30-bar cooldown after a stop-out and a hard brake
// that stops new dip-buys once equity is 10% below its peak.
//
// The bot is deterministic: no wall clock, no environment, no randomness; every
// number it uses comes from the bars the harness sent (hello, batch, orders,
// bar). It answers every batch with exactly one reply echoing its seq.

import { runBars, type BarsState, type Batch, type BuyInput, type OrderInput } from './vendor/makefun-bars.ts';

const CORE_USD = 125_000_000n; // quote units ($125) per symbol at the start
const SLICE_USD = 125_000_000n; // quote units ($125) per dip buy
const LOOK = 5; // bars for the dip return
const VOL_W = 120; // trailing bars for the volatility estimate
const K = 2.0; // dip threshold in trailing volatilities
const MIN_THR_BPS = 15; // floor on the dip threshold, in bps
const TARGET_BPS = 120; // take profit on a dip, in bps vs its entry close
const STOP_BPS = 200; // stop loss on a dip, in bps vs its entry close
const MAX_HOLD = 120; // bars before a dip is closed regardless
const COOLDOWN = 30; // bars after a stop-out before the same symbol dips again
const MAX_DIP_POS = 3; // dip positions open at once
const LOSS_BRAKE_BPS = 1000; // stop new dip-buys at 10% equity drawdown
const MAX_SLIPPAGE_BPS = 10_000; // wide open: never let slippage reject an order

/** One symbol's closes by batch seq (null where the batch held no bar). */
const closes = new Map<string, (bigint | null)[]>();

interface Dip {
  entry: bigint; // close the dip was bought on
  bar: number; // seq of the deciding batch
  qty: bigint; // filled qty once observed (0 until the fill is seen)
  qtyBefore: bigint; // position qty before the buy, to measure the fill
  observed: boolean; // the fill has been seen in the account
}
const dips = new Map<string, Dip>();
/** Seq of the last stop-loss exit per symbol. */
const lastStop = new Map<string, number>();
let peakEquity = 0n;
let coreBought = false;

/** The latest non-null close at or before seq, or null when there is none. */
function closeAt(symbol: string, seq: number): bigint | null {
  const h = closes.get(symbol);
  if (h === undefined) return null;
  for (let j = Math.min(seq, h.length - 1); j >= 0; j--) {
    const c = h[j];
    if (c !== null && c !== undefined) return c;
  }
  return null;
}

/** The 5-bar return ending at seq, in bps, or null when either end is missing. */
function ret5(symbol: string, seq: number): number | null {
  const now = closeAt(symbol, seq);
  const then = closeAt(symbol, seq - LOOK);
  if (now === null || then === null || then === 0n) return null;
  return (Number(now) / Number(then) - 1) * 10_000;
}

/** Population stdev of the 5-bar returns over the trailing VOL_W bars, in bps. */
function vol5(symbol: string, seq: number): number | null {
  const rs: number[] = [];
  for (let j = Math.max(LOOK, seq - VOL_W + 1); j <= seq; j++) {
    const r = ret5(symbol, j);
    if (r !== null) rs.push(r);
  }
  if (rs.length <= 5) return null;
  const mean = rs.reduce((a, b) => a + b, 0) / rs.length;
  const variance = rs.reduce((a, b) => a + (b - mean) * (b - mean), 0) / rs.length;
  return Math.sqrt(variance);
}

/** Bps move of `close` against `entry` (negative when below the entry). */
function bpsMove(close: bigint, entry: bigint): number {
  if (entry === 0n) return 0;
  return (Number(close) / Number(entry) - 1) * 10_000;
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    // Record this batch's bars, indexed by seq.
    for (const { symbol } of state.hello.symbols) {
      const h = closes.get(symbol) ?? [];
      while (h.length <= batch.seq) h.push(null);
      const bar = batch.bars.find((b) => b.symbol === symbol);
      h[batch.seq] = bar === undefined ? null : BigInt(bar.c);
      closes.set(symbol, h);
    }

    // Observe the fills of dip buys decided on the previous batch: the fill
    // lands at this bar's open, so the account already holds it.
    for (const [symbol, dip] of [...dips]) {
      if (dip.observed) continue;
      const held = state.positions.get(symbol)?.qty ?? 0n;
      if (held > dip.qtyBefore) {
        dip.qty = held - dip.qtyBefore;
        dip.observed = true;
      } else if (batch.seq >= dip.bar + 2) {
        // Never filled (rejected): drop it so the symbol can dip again.
        dips.delete(symbol);
      }
    }

    if (state.warmingUp) return [];
    if (state.equity > peakEquity) peakEquity = state.equity;

    // The core: equal slices of all four assets on the first tradable bar.
    if (!coreBought) {
      coreBought = true;
      const orders: OrderInput[] = [];
      let cashLeft = state.cash;
      for (const { symbol } of state.hello.symbols) {
        const room = state.weightRoom(symbol);
        const size = CORE_USD < room ? CORE_USD : room;
        const spend = size < cashLeft ? size : cashLeft;
        if (spend >= 1_000_000n) {
          orders.push({ side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS } satisfies BuyInput);
          cashLeft -= spend;
        }
      }
      return orders;
    }

    if (batch.seq < VOL_W + LOOK) return [];
    const ddBps = peakEquity > 0n ? Number(((peakEquity - state.equity) * 10_000n) / peakEquity) : 0;
    const orders: OrderInput[] = [];
    let cashLeft = state.cash;

    for (const { symbol } of state.hello.symbols) {
      const close = closeAt(symbol, batch.seq);
      if (close === null) continue;
      const held = state.positions.get(symbol)?.qty ?? 0n;
      const dip = dips.get(symbol);

      if (dip !== undefined) {
        if (!dip.observed || dip.qty === 0n) continue;
        const pnl = bpsMove(close, dip.entry);
        if (pnl >= TARGET_BPS || pnl <= -STOP_BPS || batch.seq - dip.bar >= MAX_HOLD) {
          if (pnl <= -STOP_BPS) lastStop.set(symbol, batch.seq);
          const qty = dip.qty < held ? dip.qty : held;
          if (qty > 0n) {
            orders.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
          }
          dips.delete(symbol);
        }
        continue;
      }

      // No dip open here: look for a new one.
      if (ddBps >= LOSS_BRAKE_BPS) continue;
      if (dips.size >= MAX_DIP_POS) continue;
      const stopped = lastStop.get(symbol);
      if (stopped !== undefined && batch.seq - stopped < COOLDOWN) continue;
      const r = ret5(symbol, batch.seq);
      const v = vol5(symbol, batch.seq);
      if (r === null || v === null) continue;
      const thr = Math.max(MIN_THR_BPS, K * v);
      if (r >= -thr) continue;
      const room = state.weightRoom(symbol);
      const size = SLICE_USD < room ? SLICE_USD : room;
      const spend = size < cashLeft ? size : cashLeft;
      if (spend < 1_000_000n) continue;
      orders.push({ side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS } satisfies BuyInput);
      dips.set(symbol, { entry: close, bar: batch.seq, qty: 0n, qtyBefore: held, observed: false });
      cashLeft -= spend;
    }
    return orders;
  },
});
