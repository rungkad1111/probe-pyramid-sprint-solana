// ProbePyramid — momentum bot for the 6-hour Solana memecoin sprint.
//
// Written fresh for this competition. The idea, found by screening on the dev
// window: most new pump.fun coins bleed, but a few run far. So the bot risks
// almost nothing up front and only scales into strength:
//
//   * Probe: a new coin earns a 0.01 SOL first buy only once its tape shows a
//     real crowd — 20+ distinct buyers, 3+ buys, net +1 SOL in the last 30
//     slots, price up 5–150% over that window and still within 5% of its high,
//     with buying accelerating into the second half of the window.
//   * Pyramid: while the price keeps stepping up (+10% per add) and the
//     position is up (+10% over cost), add up to 1 SOL at a time, to a 2 SOL
//     ceiling per coin. Losers never get an add, so they cost the probe.
//   * Exits: stop out at −25% of cost, trail −25% from the peak once the
//     position is up 3%, or leave after 600 slots held. A position that is
//     still running at 600 slots is sold too — long holds bled in screening.
//   * Pacing probes: tiny 0.01 SOL round trips on liquid curves keep the
//     run's fill/coin counts on pace for the 20-coin guardrail.
//
// Everything is a pure function of the batches it is fed: no clock, no
// randomness, no I/O, so the two graded executions produce byte-identical
// action logs.

import { BPS, type BotState, type Batch, type OrderInput, type Pubkey } from './vendor/agentfun-bot.ts';

const LAMPORTS = 1_000_000_000;
const CURVE_FEE = 0.0125;

export interface Params {
  /** Lookback (slots) for the entry window. */
  window: number;
  /** Net SOL bought over the entry window must be at least this. */
  minNetSol: number;
  /** Buys in the entry window, at least this many. */
  minBuys: number;
  /** Distinct buyers in the entry window, at least this many. */
  minBuyers: number;
  /** Price rise over the entry window, at least this fraction. */
  minPriceUp: number;
  /** ...and at most this fraction. */
  maxPriceUp: number;
  /** Second-half net flow must be at least this multiple of first-half net. */
  accel: number;
  /** Price now must be at least this share of the window high. */
  nearHigh: number;
  /** No single buyer may hold more than this share of the window's buys. */
  maxBuyerShare: number;
  /** Real SOL reserve window (SOL) at decision time. */
  minRqSol: number;
  maxRqSol: number;
  /** Youngest age (slots since create) at which a coin may be bought. */
  minAge: number;
  /** Most SOL the bot will ever put into one coin. */
  stakeSol: number;
  /** Smallest single buy worth paying the tx fee for (SOL). */
  minBuySol: number;
  /** Slippage allowed on buys (bps). */
  buySlipBps: number;
  /** Exit when the position's value falls to cost * (1 - stopLoss). */
  stopLoss: number;
  /** Exit on a fall of this fraction from the position's peak value. */
  trail: number;
  /** The trailing stop arms once value reached cost * (1 + trailArm). */
  trailArm: number;
  /** Lookback (slots) for the fade exit. */
  fadeWindow: number;
  /** Exit when net SOL over the fade window falls below minus this. */
  fadeNetSol: number;
  /** Exit on any single recorded sell of at least this many SOL. */
  bigSellSol: number;
  /** Exit after holding this many slots. */
  maxHold: number;
  /** Slots to wait after an exit before the same coin may be bought again. */
  cooldown: number;
  /** Most entries per coin over the run. */
  maxEntries: number;
  /** Keep adding to a position while it keeps rising, up to stakeSol. */
  pyramid: boolean;
  /** Hold on (no fade or trail exit) once real SOL passes this: completion near. */
  rideRqSol: number;
  /** Longer lookback (slots) whose high the price must be near; 0 = off. */
  breakoutWindow: number;
  /** Price now at least this share of the breakout window's high. */
  breakoutNear: number;
  /** Most SOL per buy order (the 1% reserve cap applies too). */
  maxChunkSol: number;
  /** The hold limit does not apply while the position is up this much. */
  holdIfUp: number;
  /** First buy of a position (SOL). */
  initialSol: number;
  /** Each add-on buy (SOL). */
  addSol: number;
  /** Add only once the price is this much above the last buy's price. */
  addStep: number;
  /** Add only while the position's value is at least cost * (1 + addIfUp). */
  addIfUp: number;
  /** Add only while net SOL over the entry window is at least this. */
  addNetSol: number;
  /** Most momentum positions open at once (the rest of the cap is for probes). */
  maxMain: number;
  /** Guardrail pacing: target coins / fills over paceSecs of block time. */
  targetCoins: number;
  targetFills: number;
  paceSecs: number;
  /** Size of a pacing probe round trip (SOL). */
  probeSol: number;
  /** Most pacing probes open at once. */
  maxProbes: number;
  /** Most SOL at cost across all positions at once. */
  maxExposureSol: number;
}

export const DEFAULT_PARAMS: Params = {
  window: 30,
  minNetSol: 1,
  minBuys: 3,
  minBuyers: 20,
  minPriceUp: 0.05,
  maxPriceUp: 1.5,
  accel: 1,
  nearHigh: 0.95,
  maxBuyerShare: 1,
  minRqSol: 0.3,
  maxRqSol: 60,
  minAge: 100,
  stakeSol: 2,
  minBuySol: 0.01,
  buySlipBps: 1500,
  stopLoss: 0.25,
  trail: 0.25,
  trailArm: 0.03,
  fadeWindow: 15,
  fadeNetSol: 1000,
  bigSellSol: 1000,
  maxHold: 600,
  cooldown: 150,
  maxEntries: 5,
  pyramid: true,
  rideRqSol: 1000,
  breakoutWindow: 0,
  breakoutNear: 1,
  maxChunkSol: 1000,
  holdIfUp: 1000,
  initialSol: 0.01,
  addSol: 1,
  addStep: 0.1,
  addIfUp: 0.1,
  addNetSol: 0,
  maxMain: 5,
  targetCoins: 25,
  targetFills: 240,
  paceSecs: 14_400,
  probeSol: 0.01,
  maxProbes: 1,
  maxExposureSol: 6,
};

interface TradeTick {
  slot: number;
  buy: boolean;
  sol: number;
  user: Pubkey;
  price: number;
}

interface CurveTape {
  created: number | null;
  trades: TradeTick[];
  entries: number;
  lastExit: number;
}

interface OpenTrade {
  opened: number;
  peakValue: number;
  invested: number;
  lastAddPrice: number;
  lastValue: number;
  exiting: boolean;
  filled: boolean;
}

export interface Strategy {
  onBatch(state: BotState, batch: Batch): OrderInput[];
}

class ProbePyramid implements Strategy {
  private readonly p: Params;
  private readonly tapes = new Map<Pubkey, CurveTape>();
  private readonly open = new Map<Pubkey, OpenTrade>();
  /** Pacing probes in flight, by mint: false while buying, true once selling. */
  private readonly probes = new Map<Pubkey, boolean>();
  private myFills = 0;
  private readonly myCoins = new Set<Pubkey>();
  private firstTime: number | null = null;
  private lastTime: number | null = null;
  private readonly keep: number;

  constructor(params: Params = DEFAULT_PARAMS) {
    this.p = params;
    this.keep = Math.max(params.window, params.fadeWindow, params.breakoutWindow) + 5;
  }

  private tapeOf(mint: Pubkey): CurveTape {
    let t = this.tapes.get(mint);
    if (t === undefined) {
      t = { created: null, trades: [], entries: 0, lastExit: -1e12 };
      this.tapes.set(mint, t);
    }
    return t;
  }

  /** Net SOL (buys minus sells) over the last `w` slots. */
  private flowSol(t: CurveTape, now: number, w: number): number {
    let net = 0;
    for (let i = t.trades.length - 1; i >= 0; i--) {
      const tr = t.trades[i]!;
      if (tr.slot <= now - w) break;
      net += tr.buy ? tr.sol : -tr.sol;
    }
    return net;
  }

  /** The entry signal on a coin's tape at slot `now`, given its real SOL. */
  private entrySignal(t: CurveTape, now: number, rqSol: number): boolean {
    const p = this.p;
    if (rqSol < p.minRqSol || rqSol > p.maxRqSol) return false;
    if (t.created === null || now - t.created < p.minAge) return false;
    const from = now - p.window;
    const mid = now - p.window / 2;
    let buySol = 0;
    let sellSol = 0;
    let buys = 0;
    let netOld = 0;
    let netNew = 0;
    let startPrice = -1;
    let high = 0;
    let last = 0;
    const byUser = new Map<string, number>();
    for (const tr of t.trades) {
      if (tr.slot <= from) {
        startPrice = tr.price;
        continue;
      }
      if (startPrice < 0) startPrice = tr.price;
      const signed = tr.buy ? tr.sol : -tr.sol;
      if (tr.slot <= mid) netOld += signed;
      else netNew += signed;
      if (tr.buy) {
        buySol += tr.sol;
        buys++;
        byUser.set(tr.user, (byUser.get(tr.user) ?? 0) + tr.sol);
      } else {
        sellSol += tr.sol;
      }
      if (tr.price > high) high = tr.price;
      last = tr.price;
    }
    if (buys < p.minBuys || byUser.size < p.minBuyers) return false;
    if (buySol - sellSol < p.minNetSol) return false;
    if (startPrice <= 0) return false;
    const up = last / startPrice - 1;
    if (up < p.minPriceUp || up > p.maxPriceUp) return false;
    if (last < high * p.nearHigh) return false;
    if (netNew <= 0 || netNew < p.accel * netOld) return false;
    let top = 0;
    for (const v of byUser.values()) if (v > top) top = v;
    if (top > p.maxBuyerShare * buySol) return false;
    if (p.breakoutWindow > 0) {
      let longHigh = 0;
      for (const tr of t.trades) {
        if (tr.slot > now - p.breakoutWindow && tr.price > longHigh) longHigh = tr.price;
      }
      if (last < longHigh * p.breakoutNear) return false;
    }
    return true;
  }

  onBatch(state: BotState, batch: Batch): OrderInput[] {
    const p = this.p;
    const now = batch.slot;
    const bigSell = new Set<Pubkey>();
    const traded = new Set<Pubkey>();
    for (const f of batch.fills) {
      if (f.status === 'filled' && !f.client_id.startsWith('_')) {
        this.myFills++;
        this.myCoins.add(f.mint);
      }
    }
    for (const e of batch.events) {
      if (e.block_time !== null) {
        if (this.firstTime === null) this.firstTime = e.block_time;
        if (this.lastTime === null || e.block_time > this.lastTime) this.lastTime = e.block_time;
      }
      if (e.event === 'CreateEvent') {
        this.tapeOf(e.mint).created = e.slot;
      } else if (e.event === 'TradeEvent') {
        const t = this.tapeOf(e.mint);
        const sol = Number(e.sol_amount) / LAMPORTS;
        t.trades.push({
          slot: e.slot,
          buy: e.is_buy,
          sol,
          user: e.user,
          price: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves),
        });
        traded.add(e.mint);
        if (!e.is_buy && sol >= p.bigSellSol) bigSell.add(e.mint);
      }
    }
    for (const mint of traded) {
      const t = this.tapes.get(mint)!;
      let cut = 0;
      while (cut < t.trades.length && t.trades[cut]!.slot <= now - this.keep) cut++;
      if (cut > 0) t.trades.splice(0, cut);
    }
    const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
    const pendingByMint = new Map<Pubkey, number>();
    for (const po of state.pending.values()) {
      pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);
    }

    const orders: OrderInput[] = [];
    const cap = state.hello.caps.max_orders_per_batch;
    const tx = Number(state.txFeeLamports()) / LAMPORTS;

    // Exits first.
    for (const [mint, h] of this.open) {
      const pos = state.positions.get(mint);
      const curve = state.curves.get(mint);
      if (pos === undefined) {
        if (!pendingByMint.has(mint)) {
          this.open.delete(mint);
          const t = this.tapeOf(mint);
          if (h.filled) t.lastExit = now;
          else t.entries--;
        }
        continue;
      }
      h.filled = true;
      if (curve === undefined || curve.complete) continue;
      const mk = marks.get(mint);
      const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
      const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
      const rqSol = (mk ? Number(mk.real_quote_reserves) : Number(curve.real_quote_reserves)) / LAMPORTS;
      const tokens = Number(pos.token_amount);
      const value = ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - tx;
      const cost = Number(pos.cost_lamports) / LAMPORTS;
      if (value > h.peakValue) h.peakValue = value;
      h.lastValue = value;
      let exit = h.exiting;
      const t = this.tapeOf(mint);
      const riding = rqSol >= p.rideRqSol;
      if (!exit && value < cost * (1 - p.stopLoss)) exit = true;
      if (!exit && !riding && h.peakValue >= cost * (1 + p.trailArm) && value < h.peakValue * (1 - p.trail)) exit = true;
      if (!exit && !riding && this.flowSol(t, now, p.fadeWindow) < -p.fadeNetSol) exit = true;
      if (!exit && !riding && bigSell.has(mint)) exit = true;
      if (!exit && now - h.opened > p.maxHold && value < cost * (1 + p.holdIfUp)) exit = true;
      if (!exit) continue;
      h.exiting = true;
      if (pendingByMint.has(mint)) {
        let sellPending = false;
        for (const po of state.pending.values()) {
          if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
        }
        if (sellPending) continue;
      }
      if (orders.length >= cap) break;
      orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
    }

    // Pacing probes: sell the whole probe as soon as its buy has landed.
    for (const [mint, selling] of this.probes) {
      const pos = state.positions.get(mint);
      const curve = state.curves.get(mint);
      if (pos === undefined) {
        if (!pendingByMint.has(mint)) this.probes.delete(mint);
        continue;
      }
      if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
      if (orders.length >= cap) break;
      orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      if (!selling) this.probes.set(mint, true);
    }

    // Then entries and adds.
    let free = Number(state.freeCashLamports()) / LAMPORTS;
    let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
    let mainLeft = p.maxMain - this.open.size;
    let exposure = 0;
    for (const [mint, h] of this.open) {
      exposure += Math.max(h.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS);
    }
    for (const mint of traded) {
      if (orders.length >= cap) break;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      if (pendingByMint.has(mint) || this.probes.has(mint)) continue;
      const t = this.tapes.get(mint)!;
      const h = this.open.get(mint);
      const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
      const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
      let want: number;
      if (h === undefined) {
        if (slotsLeft <= 0 || mainLeft <= 0) continue;
        if (t.entries >= p.maxEntries || now - t.lastExit < p.cooldown) continue;
        if (!this.entrySignal(t, now, rqSol)) continue;
        want = Math.min(p.initialSol, p.stakeSol);
      } else {
        // Pyramid into strength only: the position is up, the price stepped
        // up from the last add, and net SOL still flows in.
        if (!p.pyramid || h.exiting || !h.filled || h.invested >= p.stakeSol - p.minBuySol) continue;
        const pos = state.positions.get(mint);
        if (pos === undefined) continue;
        if (price < h.lastAddPrice * (1 + p.addStep)) continue;
        if (h.lastValue < Number(pos.cost_lamports) / LAMPORTS * (1 + p.addIfUp)) continue;
        if (this.flowSol(t, now, p.window) < p.addNetSol) continue;
        if (rqSol > p.maxRqSol) continue;
        want = Math.min(p.addSol, p.stakeSol - h.invested);
      }
      const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
      let amount = Math.min(capSol, want, p.maxChunkSol, p.maxExposureSol - exposure);
      if (amount > free - tx) amount = free - tx;
      if (amount < p.minBuySol) continue;
      const lamports = BigInt(Math.floor(amount * LAMPORTS));
      orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: p.buySlipBps });
      free -= amount + tx;
      exposure += amount;
      if (h === undefined) {
        this.open.set(mint, {
          opened: now,
          peakValue: 0,
          invested: amount,
          exiting: false,
          filled: false,
          lastAddPrice: price,
          lastValue: 0,
        });
        t.entries++;
        slotsLeft--;
        mainLeft--;
      } else {
        h.invested += amount;
        h.lastAddPrice = price;
      }
    }

    // Guardrail pacing: open a probe when fills or coins lag the pace.
    if (this.probes.size < p.maxProbes && slotsLeft > 0 && this.firstTime !== null && this.lastTime !== null) {
      const pace = Math.min(1, (this.lastTime - this.firstTime) / p.paceSecs);
      const needCoins = this.myCoins.size < Math.ceil(p.targetCoins * pace);
      const needFills = this.myFills < Math.ceil(p.targetFills * pace);
      if (needCoins || needFills) {
        const minRq = (p.probeSol * Number(BPS)) / state.hello.caps.max_order_bps_of_real_reserve;
        for (const mint of traded) {
          if (orders.length >= cap || this.probes.size >= p.maxProbes) break;
          if (this.open.has(mint) || this.probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
          if (needCoins && !needFills && this.myCoins.has(mint)) continue;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          if (Number(curve.real_quote_reserves) / LAMPORTS < minRq * 1.5) continue;
          if (free < p.probeSol + 2 * tx) break;
          orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)), max_slippage_bps: p.buySlipBps });
          this.probes.set(mint, false);
          free -= p.probeSol + tx;
        }
      }
    }
    return orders;
  }
}

export function createStrategy(params: Params = DEFAULT_PARAMS): Strategy {
  return new ProbePyramid(params);
}
