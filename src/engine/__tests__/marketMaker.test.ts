import { describe, expect, it, vi } from 'vitest'
import {
  computeAvellanedaStoikovQuotes as quote, computeMarkoutCurve, computeNaiveQuotes,
  computeOFI, runLab2MarketMaking as run, VpinTracker,
} from '../marketMaker'
import { OrderBook } from '../orderBook'
import { LAB1_PRESETS, LAB2_DEFAULTS, LAB2_PRESETS } from '../presets'
import type { Lab2Config, Lab2Result, MakerFill, Side } from '../types'

const params = { midTick: 100, inventory: 0, gamma: 0.125, sigma: 2, kappa: 0.5, tau: 3 }
const models = ['naive', 'avellanedaStoikov'] as const
const quiet: Lab2Config = {
  ...LAB2_DEFAULTS, duration: 1, fps: 4, alpha: LAB1_PRESETS[3].config.alpha,
  mu: [1e-9, 1e-9, 1e-9, 1e-9, 1e-9, 1e-9], quoteQty: 4, maxInventory: 3,
  initialBook: {
    bids: [
      { priceTick: 100, quantities: [2, 3] }, { priceTick: 99, quantities: [7] },
      { priceTick: 98, quantities: [10] },
    ],
    asks: [{ priceTick: 101, quantities: [5] }],
  },
}

function checkPnlRates(r: Lab2Result, fps: number) {
  for (const key of models) {
    const pnl = r.frames.map(f => f[key].totalPnL)
    const n = pnl.length - 1
    const mean = (pnl[n] - pnl[0]) / n
    let sumSquares = 0
    for (let i = 1; i <= n; i++) sumSquares += (pnl[i] - pnl[i - 1]) ** 2
    const variancePerSecond = (sumSquares / n - mean ** 2) * fps
    const std = Math.sqrt(variancePerSecond)
    expect(r[key].pnlStd).toBeCloseTo(std, 10)
    expect(r[key].sharpe).toBeCloseTo(std ? mean * fps / std : 0, 10)
  }
}

describe('passive maker quotes', () => {
  it('retains the liquidity spread when gamma/kappa underflows', () => {
    const gamma = 1e-200
    const kappa = 1e200
    // Isolate the liquidity term by making gamma * sigma² * tau negligible.
    const q = quote({ ...params, gamma, kappa, sigma: 1e-100, tau: 1 })
    expect(Number.isFinite(q.spread)).toBe(true)
    expect(q.spread).toBeGreaterThan(0)
    expect(q.spread).toBe(2 / kappa)
    expect(quote({ ...params, gamma, kappa, sigma: 1, tau: 1 }).spread).toBe(gamma + 2 / kappa)
  })

  it('uses total spread, rounds outward, and translates both sides with signed inventory', () => {
    for (const inventory of [-3, 0, 3]) {
      const q = quote({ ...params, inventory })
      const r = 100 - inventory * 1.5
      const spread = 1.5 + 16 * Math.log(1.25)
      expect(q.reservationPrice).toBe(r)
      expect(q.spread).toBeCloseTo(spread, 13)
      expect(q.bidTick).toBe(Math.floor(r - spread / 2))
      expect(q.askTick).toBe(Math.ceil(r + spread / 2))
    }
    expect(quote({ ...params, gamma: 1e-20 }).spread).toBeCloseTo(4, 14)
    expect(quote({ ...params, kappa: 1e25, gamma: 1e-25 })).toMatchObject({ bidTick: 99, askTick: 101 })
  })

  it('guards the tick floor, the opposite BBO and both inventory boundaries', () => {
    for (const price of [20, 100, 200]) {
      for (const inventory of [-5, -4, 0, 4, 5]) {
        for (const q of [
          quote({ ...params, midTick: price, inventory, maxInventory: 4, bestBid: 99, bestAsk: 101 }),
          computeNaiveQuotes(price, 1, inventory, 4, 99, 101),
        ]) {
          expect(q.bidTick === null).toBe(inventory >= 4)
          expect(q.askTick === null).toBe(inventory <= -4)
          if (q.bidTick !== null) expect(q.bidTick).toBeLessThanOrEqual(100)
          if (q.askTick !== null) expect(q.askTick).toBeGreaterThanOrEqual(100)
          if (q.bidTick && q.askTick) expect(q.bidTick).toBeLessThan(q.askTick)
        }
      }
    }
    expect(quote({ ...params, inventory: 100 })).toMatchObject({ bidTick: 1, askTick: 2 })
    expect(computeNaiveQuotes(2, 4, 0, 5, null, 1).bidTick).toBeNull()
    expect(computeNaiveQuotes(20, 1, 0, 5, 99, 101).askTick).toBe(100)
    expect(quote({ ...params, bestAsk: 50 }).bidTick).toBe(49)
  })

  it('rejects malformed domains before posting', () => {
    for (const key of ['gamma', 'sigma', 'kappa', 'tau', 'midTick', 'maxInventory', 'bestBid', 'bestAsk']) {
      for (const x of [0, -1, Infinity, NaN]) expect(() => quote({ ...params, [key]: x })).toThrow(RangeError)
    }
    for (const bad of [{ inventory: 1.1 }, { bestAsk: 1.5 }, { bestAsk: 10, bestBid: 10 }, { maxInventory: 2.1 }]) {
      expect(() => quote({ ...params, ...bad })).toThrow(RangeError)
    }
    expect(() => computeNaiveQuotes(1, 0, 0)).toThrow(RangeError)
    for (const bad of [
      { duration: 0 }, { fps: NaN }, { tickSize: Infinity }, { tauMin: -1 }, { tauEff: 0 },
      { quoteQty: 1.2 }, { maxInventory: 1.2 }, { volatility: 0 }, { seed: 0.2 },
      { markoutHorizonsSec: [0, 2, 1] }, { markoutHorizonsSec: [-1] }, { markoutHorizonsSec: [NaN] },
      { toxicFlow: [{ startTime: 0, endTime: 1, direction: 'BUY' as const, intervalSec: 0, qty: 1 }] },
    ]) expect(() => run({ ...quiet, ...bad })).toThrow(RangeError)
  })
})

describe('market toxicity and fill references', () => {
  it('weights signed markouts by eligible volume, includes the endpoint and excludes the unobserved tail', () => {
    const fills: MakerFill[] = [
      { timestamp: 1, preTradeMid: 100, priceTick: 99, side: 'BUY', qty: 3 },
      { timestamp: 2, preTradeMid: 98, priceTick: 100, side: 'SELL', qty: 1 },
    ]
    const path = [100, 98, 96, 101].map((midTick, timestamp) => ({ timestamp, midTick }))
    const curve = computeMarkoutCurve(fills, path, 3, [0, 0.5, 1, 2, 3])
    expect(curve.map(x => x.volume)).toEqual([4, 4, 4, 3, 0])
    expect(curve.map(x => x.markout)).toEqual([0.25, 0.25, -2.5, 2, null])
    expect(curve[2]).toMatchObject({ realizedHalfSpread: 1.25, adverseDrift: -3.75 })
    expect(curve[4]).toMatchObject({ realizedHalfSpread: null, adverseDrift: null })
    expect(() => computeMarkoutCurve(fills, [...path].reverse(), 3)).toThrow(RangeError)
    expect(() => computeMarkoutCurve([{ ...fills[0], qty: 0.1 }], path, 3)).toThrow(RangeError)
  })

  it('counts CKS adds, removals and changes at equal prices, including empty sides', () => {
    const level = (priceTick: number, qty: number) => ({ priceTick, qty, cumulativeQty: qty, orderCount: 1 })
    const old = { bids: [level(10, 4)], asks: [level(14, 7)] }
    expect(computeOFI(old, { bids: [level(10, 9)], asks: [level(14, 3)] })).toBe(9)
    expect(computeOFI(old, { bids: [level(11, 8)], asks: [level(15, 6)] })).toBe(15)
    expect(computeOFI(old, { bids: [level(9, 8)], asks: [level(13, 6)] })).toBe(-10)
    expect(computeOFI(old, { bids: [], asks: [] })).toBe(3)
    expect(computeOFI({ bids: [], asks: [] }, old)).toBe(-3)
  })

  it('splits across multiple exact buckets and evicts only completed buckets', () => {
    const v = new VpinTracker(10, 2)
    const trade = (aggressorSide: Side, qty: number) => v.add({ aggressorSide, qty })
    trade('BUY', 5)
    expect(v.value).toBeNull()
    trade('SELL', 5)
    expect(v.value).toBe(0)
    trade('BUY', 24)
    expect(v.value).toBe(1)
    expect(v.partial).toEqual({ buy: 4, sell: 0 })
    trade('SELL', 11)
    expect(v.value).toBe(0.6)
    expect(v.bucketCount).toBe(4)
    expect(v.partial).toEqual({ buy: 0, sell: 5 })
    trade('BUY', 5)
    expect(v.value).toBe(0.1)
    expect(() => trade('SELL', 1.1)).toThrow(RangeError)
    expect(() => new VpinTracker(0, 1)).toThrow(RangeError)
    expect(() => new VpinTracker(10, Infinity)).toThrow(RangeError)
  })
})

describe('causal twin books', () => {
  it.each(['stationary', 'finite'] as const)('keeps unchanged MM ids ahead of later orders in %s mode', horizon => {
    for (const side of ['BUY', 'SELL'] as const) {
      const bid = side === 'BUY'
      const post = vi.spyOn(OrderBook.prototype, 'submitLimitOrder')
      const sweep = vi.spyOn(OrderBook.prototype, 'submitMarketOrder')
      try {
        const r = run({
          ...quiet, horizon, kappa: 4, maxInventory: 20, seed: 0, duration: 0.07, offsetProbability: 1,
          mu: bid ? [20, 1e-9, 1e-9, 1e-9, 1e-9, 1e-9] : [1e-9, 20, 1e-9, 1e-9, 1e-9, 1e-9],
          initialBook: {
            bids: [100, 99].map(priceTick => ({ priceTick, quantities: [5] })),
            asks: [101, 102].map(priceTick => ({ priceTick, quantities: [5] })),
          },
          manualShocks: [
            { timestamp: 0.06, type: bid ? 'MARKET_SWEEP_BUY' : 'MARKET_SWEEP_SELL', qty: 5 },
            { timestamp: 0.07, type: bid ? 'MARKET_SWEEP_SELL' : 'MARKET_SWEEP_BUY', qty: 6 },
          ],
        })
        // A same-tick LO joins behind MM. The opposite queue empties and moves
        // the mid by half a tick. The final sweep must reach the original MM id.
        const priceTick = bid ? 100 : 101
        expect(r.tape[0]).toMatchObject({ action: 'limit', order: { side, priceTick } })
        expect(r.midPath[2].midTick).toBe(bid ? 101 : 100)
        const initial = post.mock.calls.flatMap(([o], i) =>
          o.owner === 'MM' && o.side === side && o.timestamp === 0 ? [i] : [])
        expect(initial).toHaveLength(2)
        for (const i of initial) {
          const book = post.mock.contexts[i]
          if (!(book instanceof OrderBook)) throw new Error('Expected maker book')
          const id = post.mock.results[i].value.orderId
          const j = sweep.mock.calls.findIndex(([o], k) => sweep.mock.contexts[k] === book && o.timestamp === 0.07)
          expect(sweep.mock.results[j].value.trades[1]).toMatchObject({ passiveOrderId: id, qty: 1, priceTick })
          // The partial fill now requires replenishment behind the later LO.
          expect(book.getQueuePosition(id)).toBeNull()
          const replacement = book.orderAtRank(side, 1)!
          expect(book.getQueuePosition(replacement)).toMatchObject({ priceTick, qty: 4, aheadQty: 5 })
        }
      } finally {
        post.mockRestore()
        sweep.mockRestore()
      }
    }
  })

  it('retains a partial fill when the inventory cap reduces the target to its remaining size', () => {
    const r = run({
      ...quiet, seed: 0, duration: 0.07, kappa: 4, volatility: 0.1, offsetProbability: 1,
      mu: [20, 1e-9, 1e-9, 1e-9, 1e-9, 1e-9],
      manualShocks: [
        { timestamp: 0.06, type: 'MARKET_SWEEP_SELL', qty: 6 },
        { timestamp: 0.07, type: 'MARKET_SWEEP_SELL', qty: 1 },
      ],
    })
    // After the first fill only two more shares fit. Reposting those two
    // behind the same-price LO would lose the next one-share fill.
    expect(r.tape[0]).toMatchObject({ action: 'limit', order: { priceTick: 100 } })
    for (const model of models) {
      expect(r[model].fills.map(f => f.qty)).toEqual([1, 1])
      expect(r[model].terminal.inventory).toBe(2)
    }
  })

  it('normalizes both PnL statistics per second and returns zero for a flat path', () => {
    for (const fps of [5, 30, 120]) checkPnlRates(run({ ...LAB2_DEFAULTS, fps }), fps)
    const flat = run(quiet)
    checkPnlRates(flat, quiet.fps)
    expect(flat.meanVpin).toBeNull()
    expect(flat.peakVpin).toBeNull()
  })

  it('maps a later external cancellation past MM ids even when the reference bid empties', () => {
    const r = run({
      ...quiet, seed: 0, duration: 0.07, offsetProbability: 1, mu: [20, 1e-9, 1e-9, 1e-9, 1e-9, 1e-9],
      initialBook: {
        bids: [{ priceTick: 100, quantities: [5] }], asks: [{ priceTick: 101, quantities: [5] }],
      },
      manualShocks: [
        { timestamp: 0.06, type: 'CANCEL_STORM_BID', count: 2 },
        { timestamp: 0.07, type: 'MARKET_SWEEP_SELL', qty: 5 },
      ],
    })
    // External id 3 is local id 5. The MM bid at local id 3 must survive.
    expect(r.tape).toMatchObject([
      { type: 'LO_BID', result: { orderId: 3 } },
      { cancellations: [{ orderId: 1 }, { orderId: 3 }] },
      { type: 'MO_SELL', result: { filledQty: 0 } },
    ])
    expect(r.naive.fills).toEqual([{ timestamp: 0.07, side: 'BUY', qty: 3, priceTick: 100, preTradeMid: 100.5 }])
    expect(r.naive.volumes.totalPassiveFilledQty).toBe(3)
  })

  it('respects FIFO, caps partial fills, marks after execution and carries the mid through depletion', () => {
    const r = run({
      ...quiet, kappa: 4, vpinBucketVolume: 5, manualShocks: [
        { type: 'MARKET_SWEEP_SELL', timestamp: 0.25, qty: 4 },
        { type: 'MARKET_SWEEP_SELL', timestamp: 0.5, qty: 3 },
        { type: 'MARKET_SWEEP_SELL', timestamp: 0.75, qty: 10 },
        { type: 'MARKET_SWEEP_BUY', timestamp: 1, qty: 5 },
      ],
    })
    expect(r.naive.fills).toEqual([
      { timestamp: 0.5, priceTick: 100, qty: 2, side: 'BUY', preTradeMid: 100.5 },
      { timestamp: 0.75, priceTick: 99, qty: 1, side: 'BUY', preTradeMid: 100 },
      { timestamp: 1, priceTick: 100, qty: 4, side: 'SELL', preTradeMid: 99.5 },
    ])
    expect(r.frames.map(f => f.midTick)).toEqual([100.5, 100.5, 100, 99.5, 99.5])
    expect(r.frames.map(f => f.ofi)).toEqual([0, -4, -1, -5, 5])
    expect(r.frames.map(f => f.vpin)).toEqual([null, null, 1, 1, 0.8])
    expect(r.frames[2].naive).toMatchObject({ inventory: 2, reservationPrice: 100, askTick: 101 })
    expect(r.frames[2].avellanedaStoikov).toMatchObject({ inventory: 2, reservationPrice: 99.6, askTick: 100 })
    expect(r.frames[3].naive).toMatchObject({
      bidTick: null, inventory: 3, cash: -299, spreadCapture: 2, inventoryDrag: -2.5, totalPnL: -0.5,
    })
    expect(r.naive.terminal).toMatchObject({
      inventory: -1, cash: 101, spreadCapture: 4, inventoryDrag: -2.5, totalPnL: 1.5,
    })
    expect(run({ ...quiet, fps: 1, manualShocks: r.tape.map(e => e.shock!) }).frames[1].ofi).toBe(-5)
  })

  it('uses the configured horizon at the decision time, with no reaction before a shock', () => {
    const c: Lab2Config = {
      ...quiet, horizon: 'finite', tauMin: 0.4,
      toxicFlow: [{ direction: 'BUY', startTime: 0.75, endTime: 1, intervalSec: 0.25, qty: 3 }],
    }
    const r = run(c)
    expect(r.frames.slice(0, 3)).toEqual(run({ ...c, toxicFlow: [] }).frames.slice(0, 3))
    expect(r.tape.map(e => e.type)).toEqual(['MO_BUY', 'MO_BUY'])
    const liquidity = 20 * Math.log1p(0.05)
    expect(r.frames[0].avellanedaStoikov.spread).toBeCloseTo(0.1 + liquidity, 13)
    expect(r.frames[3].avellanedaStoikov.spread).toBeCloseTo(0.04 + liquidity, 13)
    expect(run(quiet).frames[0].avellanedaStoikov.spread).toBeCloseTo(0.2 + liquidity, 13)
    const stopped = run({ ...c, maxEvents: 1 })
    expect(stopped.endTime).toBe(0.75)
    expect(stopped.frames.at(-1)?.timestamp).toBe(0.75)
    expect(stopped.frames[0]).toEqual(r.frames[0])
  })

  it.each(LAB2_PRESETS)('reconciles every frame and verifies both L3 books in $name', ({ config }) => {
    const check = vi.spyOn(OrderBook.prototype, 'assertInvariants')
    const post = vi.spyOn(OrderBook.prototype, 'submitLimitOrder')
    const r = run(config)
    const books = new Set(post.mock.contexts.filter((_, i) => post.mock.calls[i][0].owner === 'MM'))
    const checked = new Set(check.mock.contexts)
    post.mockRestore()
    check.mockRestore()
    expect(books.size).toBe(2)
    for (const book of books) expect(checked.has(book)).toBe(true)
    expect(r.truncated).toBe(false)
    expect(JSON.stringify(run(config))).toBe(JSON.stringify(r))
    const other = run({ ...config, fps: 7, halfSpreadTicks: 3 })
    expect(other.tape).toEqual(r.tape)
    expect(other.avellanedaStoikov.fills).toEqual(r.avellanedaStoikov.fills)
    expect(other.avellanedaStoikov.markoutCurve).toEqual(r.avellanedaStoikov.markoutCurve)
    checkPnlRates(r, config.fps)
    const observed = r.frames.flatMap(f => f.vpin === null ? [] : [f.vpin])
    expect(r.meanVpin).toBe(observed.reduce((sum, v) => sum + v, 0) / observed.length)
    expect(r.peakVpin).toBe(Math.max(...observed))
    let ofi = 0
    for (const frame of r.frames) {
      ofi += frame.ofi
      expect(frame.cumulativeOfi).toBe(ofi)
      if (frame.vpin !== null && !(frame.vpin >= 0 && frame.vpin <= 1)) throw new Error('VPIN range')
    }
    for (const key of models) {
      const result = r[key]
      expect(result.fillCount).toBeGreaterThan(0)
      expect(result.terminal).toEqual(r.frames.at(-1)![key])
      let cash = 0
      let inventory = 0
      let peak = 0
      let spread = 0
      let index = 0
      for (const frame of r.frames) {
        while (index < result.fills.length && result.fills[index].timestamp <= frame.timestamp) {
          const f = result.fills[index++]
          const signed = f.side === 'BUY' ? f.qty : -f.qty
          cash -= signed * f.priceTick
          inventory += signed
          peak = Math.max(peak, Math.abs(inventory))
          spread += signed * (f.preTradeMid - f.priceTick)
          if (Math.abs(inventory) > config.maxInventory) throw new Error('Exceeded inventory cap')
        }
        const m = frame[key]
        const value = cash + inventory * frame.midTick
        if (cash !== m.cash || inventory !== m.inventory || spread !== m.spreadCapture ||
            value !== m.totalPnL || m.totalPnLCurrency !== value * config.tickSize ||
            !(Math.abs(spread + m.inventoryDrag - value) < 1e-9)) throw new Error('Bad PnL at ' + frame.timestamp)
      }
      expect(result.maxAbsInventory).toBe(peak)
      expect(result.markoutCurve.map(p => p.horizonSec)).toEqual([0, 0.1, 0.25, 0.5, 1, 2, 5, 10])
      for (const p of result.markoutCurve) {
        if (p.volume) expect(Math.abs(p.realizedHalfSpread! + p.adverseDrift! - p.markout!)).toBeLessThan(1e-9)
      }
    }
    if (config.toxicFlow.length) {
      expect(r.naive.markoutCurve.find(p => p.horizonSec === 1)!.adverseDrift).toBeLessThan(0)
      expect(r.avellanedaStoikov.maxAbsInventory).toBeLessThan(r.naive.maxAbsInventory)
      expect(Math.abs(r.avellanedaStoikov.terminal.inventory)).toBeLessThan(Math.abs(r.naive.terminal.inventory))
    }
  })

  it('exposes adverse drift on the sell wave versus the same seed without forced flow', () => {
    const c = LAB2_PRESETS[1].config
    const wave = run(c)
    const control = run({ ...c, toxicFlow: [] })
    expect(wave.tape.filter(e => e.shock && e.type === 'MO_SELL')).toHaveLength(19)
    expect(wave.naive.markoutCurve.at(-1)!.adverseDrift).toBeLessThan(-0.5)
    expect(wave.naive.terminal.inventoryDrag).toBeLessThan(0)
    expect(wave.frames[16 * c.fps].midTick).toBeLessThan(control.frames[16 * c.fps].midTick)
  })
})

it('R1-N2 clamps the new ask against the second bid when only the maker rests at the best bid', () => {
  // Risk = 4. Mid 105 gives a bid at 102 inside 100/110. Selling two
  // leaves one of our three there, while the external bid stays at 100.
  const result = run({
    ...quiet, riskAversion: 2, volatility: 1, tauEff: 2, kappa: 2,
    initialBook: {
      bids: [{ priceTick: 100, quantities: [10] }],
      asks: [{ priceTick: 110, quantities: [10] }],
    },
    manualShocks: [{ type: 'MARKET_SWEEP_SELL', timestamp: 0.5, qty: 2 }],
  })
  expect(result.frames[0].avellanedaStoikov.bidTick).toBe(102)
  expect(result.avellanedaStoikov.fills).toMatchObject([{ priceTick: 102, qty: 2 }])
  const next = result.avellanedaStoikov.terminal
  expect(Math.ceil(next.reservationPrice + next.spread / 2)).toBeLessThanOrEqual(100)
  expect(next.askTick).toBe(101)
})
