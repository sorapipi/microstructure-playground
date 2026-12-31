import { describe, expect, it } from 'vitest'
import { OrderBook } from '../orderBook'
import { Prng } from '../prng'
import type { Side } from '../types'

function seeded() {
  const book = new OrderBook()
  book.seedInitialBook({
    bids: [{ priceTick: 100, quantities: [6, 4, 9] }, { priceTick: 98, quantities: [2] }],
    asks: [{ priceTick: 103, quantities: [10] }, { priceTick: 101, quantities: [5, 7] }],
  })
  book.assertInvariants()
  return book
}

describe('price-time L3', () => {
  it('indexes orders by price then FIFO and clamps ranks only at the last live order', () => {
    const book = seeded()
    const ranks = (side: Side) => [0, 1, 2, 3, 4, 100].map(rank => book.orderAtRank(side, rank))
    expect(ranks('BUY')).toEqual([1, 2, 3, 4, 4, 4])
    expect(ranks('SELL')).toEqual([6, 7, 5, 5, 5, 5])
    book.cancelOrder(2, 1)
    book.submitMarketOrder({ side: 'SELL', qty: 7, timestamp: 2 })
    expect(ranks('BUY')).toEqual([3, 4, 4, 4, 4, 4])
    book.submitMarketOrder({ side: 'BUY', qty: 22, timestamp: 3 })
    expect(book.orderAtRank('SELL', 0)).toBeUndefined()
    for (const rank of [-1, 1.5, Infinity, NaN]) {
      expect(() => book.orderAtRank('BUY', rank)).toThrow(RangeError)
    }
    book.assertInvariants()
  })

  it('rejects invalid sides and nonfinite times without consuming IDs or moving the clock', () => {
    const book = seeded()
    const depth = book.getDepthSnapshot(3)
    const volumes = book.volumes
    const order = { side: 'BUY' as const, priceTick: 100, qty: 1, timestamp: 1 }
    for (const invalid of [{ side: 'BID' as Side }, { timestamp: Infinity }, { timestamp: NaN }]) {
      expect(() => book.submitMarketOrder({ ...order, ...invalid })).toThrow(RangeError)
      expect(() => book.submitLimitOrder({ ...order, ...invalid })).toThrow(RangeError)
    }
    for (const timestamp of [Infinity, NaN]) {
      expect(() => book.cancelOrder(1, timestamp)).toThrow(RangeError)
      expect(() => new OrderBook().seedInitialBook({ bids: [], asks: [], timestamp })).toThrow(RangeError)
    }
    expect(book.getDepthSnapshot(3)).toEqual(depth)
    expect(book.volumes).toEqual(volumes)
    expect(book.submitLimitOrder({ ...order, timestamp: 0 }).orderId).toBe(8)
    book.assertInvariants()
  })

  it('guards cumulative volume even after liquidity leaves the book', () => {
    const book = new OrderBook()
    const max = Number.MAX_SAFE_INTEGER
    const seed = (quantities: number[]) => book.seedInitialBook({
      bids: [{ priceTick: 10, quantities }], asks: [],
    })
    expect(() => seed([max, 1])).toThrow(RangeError)
    seed([max - 1])
    const order = { side: 'BUY' as const, priceTick: 10, qty: 1, timestamp: 1 }
    expect(book.submitLimitOrder(order).orderId).toBe(2)
    book.cancelOrder(1, 1)
    const volumes = book.volumes
    expect(() => book.submitLimitOrder({ ...order, timestamp: 2 })).toThrow(RangeError)
    expect(book.volumes).toEqual(volumes)
    expect(book.submitMarketOrder({ side: 'SELL', qty: 1, timestamp: 1 }).orderId).toBe(3)
    book.assertInvariants()
  })

  it('executes at maker prices, preserving FIFO on partial fills and sweeping best first', () => {
    const book = seeded()
    const first = book.submitMarketOrder({ side: 'BUY', qty: 8, timestamp: 1 })
    expect(first.trades.map(t => [t.passiveOrderId, t.qty])).toEqual([[6, 5], [7, 3]])
    expect(first).toMatchObject({ avgPriceTick: 101, filledQty: 8, unfilledQty: 0 })
    expect(book.getQueuePosition(7)).toEqual({
      priceTick: 101, side: 'SELL', qty: 4, aheadCount: 0, aheadQty: 0, levelTotalQty: 4,
    })
    const second = book.submitMarketOrder({ side: 'BUY', qty: 10, timestamp: 1 })
    expect(second.trades.map(t => [t.passiveOrderId, t.priceTick, t.qty])).toEqual([[7, 101, 4], [5, 103, 6]])
    expect(second.avgPriceTick).toBe(102.2)
    expect(book.getDepthSnapshot(2)).toEqual({
      bestBid: 100, bestAsk: 103, spreadTicks: 3, midPriceTick: 101.5,
      bids: [
        { priceTick: 100, qty: 19, cumulativeQty: 19, orderCount: 3 },
        { priceTick: 98, qty: 2, cumulativeQty: 21, orderCount: 1 },
      ],
      asks: [{ priceTick: 103, qty: 4, cumulativeQty: 4, orderCount: 1 }],
    })
    book.assertInvariants()
  })

  it('rests only the crossing residual, then fills and cancels it with exact ledgers', () => {
    const book = seeded()
    const cross = book.submitLimitOrder({ side: 'SELL', priceTick: 99, qty: 28, timestamp: 0 })
    expect(cross).toMatchObject({ orderId: 8, filledQty: 19, restingQty: 9, status: 'PARTIALLY_FILLED' })
    expect(cross.trades.map(t => t.passiveOrderId)).toEqual([1, 2, 3])
    expect(book.getDepthSnapshot(1)).toMatchObject({ bestBid: 98, bestAsk: 99 })
    const hit = book.submitLimitOrder({ side: 'BUY', priceTick: 99, qty: 4, timestamp: 0 })
    expect(hit).toMatchObject({ restingQty: 0, filledQty: 4, status: 'FILLED' })
    expect(book.cancelOrder(8, 1)).toEqual({ canceled: true, priceTick: 99, side: 'SELL', canceledQty: 5 })
    expect(book.volumes).toEqual({
      initialQty: 43, totalLimitSubmittedQty: 9, currentRestingQty: 24, totalCanceledQty: 5,
      totalAggressiveFilledQty: 23, totalPassiveFilledQty: 23,
    })
    book.assertInvariants()
  })

  it('never increases ahead volume on later arrivals, cancel, partial and full fills', () => {
    const book = seeded()
    const track = () => {
      book.assertInvariants()
      const q = book.getQueuePosition(3)!
      return [q.aheadQty, q.aheadCount, q.levelTotalQty]
    }
    const trace = [track()]
    book.submitLimitOrder({ side: 'BUY', priceTick: 100, qty: 8, timestamp: 0 })
    trace.push(track())
    book.cancelOrder(2, 1)
    trace.push(track())
    book.submitMarketOrder({ side: 'SELL', qty: 2, timestamp: 1 })
    trace.push(track())
    book.submitMarketOrder({ side: 'SELL', qty: 4, timestamp: 2 })
    trace.push(track())
    expect(trace).toEqual([[10, 2, 19], [10, 2, 27], [6, 1, 23], [4, 1, 21], [0, 0, 17]])
    expect(book.getQueuePosition(8)?.aheadQty).toBe(9)
  })

  it('reports thin and empty book shortfalls, prunes levels and tolerates repeated cancellation', () => {
    const book = seeded()
    expect(book.cancelOrder(5, 0).canceledQty).toBe(10)
    const run = () => book.submitMarketOrder({ side: 'BUY', qty: 20, timestamp: 1 })
    expect(run()).toMatchObject({ unfilledQty: 8, filledQty: 12, avgPriceTick: 101 })
    expect(run()).toMatchObject({ unfilledQty: 20, filledQty: 0, avgPriceTick: null, trades: [] })
    for (const id of [5, 6, 7, 100]) {
      expect(book.cancelOrder(id, 2)).toEqual({ canceled: false, canceledQty: 0 })
      expect(book.getQueuePosition(id)).toBeNull()
    }
    expect(book.getDepthSnapshot(1)).toMatchObject({ bestAsk: null, spreadTicks: null, midPriceTick: null, asks: [] })
    book.assertInvariants()
  })

  it('rejects malformed orders, crossed seeds and time reversal before mutation', () => {
    const book = new OrderBook()
    const level = { priceTick: 1, quantities: [1] }
    expect(() => book.seedInitialBook({ bids: [level], asks: [level] })).toThrow()
    const order = { side: 'BUY' as const, qty: 1, priceTick: 1, timestamp: 1 }
    for (const invalid of [0, -1, 1.1, NaN, Infinity, 2 ** 53]) {
      expect(() => book.submitLimitOrder({ ...order, priceTick: invalid })).toThrow()
      expect(() => book.submitMarketOrder({ ...order, qty: invalid })).toThrow()
    }
    expect(book.submitLimitOrder(order).orderId).toBe(1)
    expect(() => book.cancelOrder(1, 0)).toThrow()
    expect(() => book.cancelOrder(1, NaN)).toThrow()
    book.assertInvariants()
  })
})

function fuzz(seed: number, limitPct: number, marketPct: number, steps: number) {
  const book = seeded()
  const rng = new Prng(seed)
  const tape = []
  let lastId = 7
  let liveCancels = 0
  let trades = 0
  for (let timestamp = 1; timestamp <= steps; timestamp++) {
    const side: Side = rng.nextInt(0, 1) ? 'BUY' : 'SELL'
    const kind = rng.nextInt(1, 100)
    const qty = rng.nextInt(1, 20)
    if (kind <= limitPct + marketPct) {
      const result = kind <= limitPct
        ? book.submitLimitOrder({ side, qty, timestamp, priceTick: rng.nextInt(91, 109) })
        : book.submitMarketOrder({ side, qty, timestamp })
      if (result.orderId !== ++lastId) throw new Error('ID discontinuity')
      trades += result.trades.length
      tape.push(result)
    } else {
      const id = book.orderAtRank(side, rng.nextInt(0, 8)) ?? rng.nextInt(1, lastId)
      const result = book.cancelOrder(id, timestamp)
      if (result.canceled) liveCancels++
      tape.push(result)
    }
    book.assertInvariants()
  }
  book.assertInvariants()
  expect(liveCancels).toBeGreaterThan(0)
  expect(trades).toBeGreaterThan(0)
  return JSON.stringify([tape, book.getDepthSnapshot(100), book.volumes])
}

it.each([
  [17, 76, 10], [123, 45, 40], [2026, 50, 8], [0, 60, 20],
])('checks all invariants after 3,000 events (seed %i, limit %i%%, market %i%%)', (seed, limit, market) => {
  fuzz(seed, limit, market, 3000)
})

it('replays identical serialized L3 histories bit for bit', () => {
  expect(fuzz(401, 55, 20, 500)).toBe(fuzz(401, 55, 20, 500))
})

it('locks SplitMix32 seed zero to the first eight unsigned words', () => {
  const rng = new Prng(0)
  expect(Array.from({ length: 8 }, () => rng.nextFloat() * 2 ** 32)).toEqual([
    0x64625032, 0xd9c0799c, 0xaf362e10, 0x7fa88912,
    0xc4671b39, 0xf1d2eee4, 0x867a4029, 0xa3772475,
  ])
})

it('keeps open uniforms off the endpoints even at the zero word', () => {
  // The first state increment wraps to zero for this seed.
  const rng = new Prng(-0x9e3779b9)
  expect(rng.nextOpenFloat()).toBe(0.5 / 2 ** 32)
  const draws = Array.from({ length: 10000 }, () => rng.nextOpenFloat())
  expect(draws.every(x => x > 0 && x < 1)).toBe(true)
})

it('validates geometric p and matches the zero mass and mean of failures before success', () => {
  const rng = new Prng(12345)
  for (const p of [-1, 0, 1 + Number.EPSILON, Infinity, NaN]) {
    expect(() => rng.nextGeometric(p)).toThrow(RangeError)
  }
  expect(rng.nextGeometric(1)).toBe(0)
  const p = 0.25
  const n = 50000
  let sum = 0
  let zeros = 0
  for (let i = 0; i < n; i++) {
    const failures = rng.nextGeometric(p)
    if (!Number.isSafeInteger(failures) || failures < 0) throw new Error('Invalid failure count')
    sum += failures
    if (failures === 0) zeros++
  }
  expect(Math.abs(zeros / n - p)).toBeLessThan(4 * Math.sqrt(p * (1 - p) / n))
  expect(Math.abs(sum / n - (1 - p) / p)).toBeLessThan(4 * Math.sqrt((1 - p) / (n * p ** 2)))
})

it('replays PRNG state and respects distribution domains', () => {
  const rng = new Prng(-42)
  const clone = rng.clone()
  for (let i = 0; i < 1000; i++) {
    const value = rng.nextFloat()
    expect(value).toBe(clone.nextFloat())
    expect(value >= 0 && value < 1).toBe(true)
  }
  for (let i = 0; i < 1000; i++) {
    const open = rng.nextOpenFloat()
    const int = rng.nextInt(-3, 3)
    const geo = rng.nextGeometric(0.3)
    expect(open > 0 && open < 1 && Number.isFinite(rng.nextNormal()) && rng.nextExp(1) > 0).toBe(true)
    expect(Number.isInteger(int) && int >= -3 && int <= 3 && Number.isInteger(geo) && geo >= 0).toBe(true)
  }
  expect(rng.nextGeometric(1)).toBe(0)
  expect(() => new Prng(0.5)).toThrow()
  expect(() => rng.nextInt(3, 2)).toThrow()
  for (const x of [-1, 0, Infinity, NaN]) {
    expect(() => rng.nextExp(x)).toThrow()
    expect(() => rng.nextGeometric(x)).toThrow()
  }
})
