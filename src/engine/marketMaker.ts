import { runLab1Cascade } from './lab1Cascade'
import { OrderBook } from './orderBook'
import type {
  DepthSnapshot, Lab2Config, Lab2Frame, Lab2Result, MakerFill, MakerFrame, MakerResult,
  ManualShock, MarkoutPoint, MidPoint, QueuePosition, QuoteInputs, Quotes, Side, TapeEntry, Trade,
} from './types'

const positive = (x: number) => Number.isFinite(x) && x > 0
const quantity = (x: number) => Number.isSafeInteger(x) && x > 0
const validSide = (s: Side) => s === 'BUY' || s === 'SELL'
const horizons = [0, 0.1, 0.25, 0.5, 1, 2, 5, 10]

function passive(
  reservationPrice: number, spread: number, inventory: number, maxInventory?: number,
  bestBid: number | null = null, bestAsk: number | null = null,
): Quotes {
  if (!Number.isFinite(reservationPrice) || !positive(spread) || !Number.isSafeInteger(inventory) ||
      (maxInventory !== undefined && !quantity(maxInventory)) ||
      (bestBid !== null && !quantity(bestBid)) || (bestAsk !== null && !quantity(bestAsk)) ||
      (bestBid !== null && bestAsk !== null && bestBid >= bestAsk)) {
    throw new RangeError('Invalid quote or book')
  }
  let bid = Math.floor(reservationPrice - spread / 2)
  let ask = Math.ceil(reservationPrice + spread / 2)
  if (bid >= ask) {
    bid--
    ask++
  }
  bid = Math.max(1, bid)
  if (bestAsk !== null) bid = Math.min(bid, bestAsk - 1)
  ask = Math.max(ask, bid + 1, (bestBid ?? 0) + 1)
  if (!quantity(ask)) throw new RangeError('Unrepresentable quote')
  const cap = maxInventory ?? Infinity
  return {
    reservationPrice, spread,
    bidTick: bid < 1 || inventory >= cap ? null : bid,
    askTick: inventory <= -cap ? null : ask,
  }
}

export function computeAvellanedaStoikovQuotes(input: QuoteInputs): Quotes {
  if (!input) throw new RangeError('Missing A-S inputs')
  const { midTick, inventory, gamma, sigma, kappa, tau, maxInventory, bestBid, bestAsk } = input
  if (![midTick, gamma, sigma, kappa, tau].every(positive)) throw new RangeError('Invalid A-S inputs')
  const risk = gamma * sigma ** 2 * tau
  const ratio = gamma / kappa
  const liquidity = ratio === 0 ? 1 / kappa : Math.log1p(ratio) / gamma
  return passive(midTick - inventory * risk, risk + 2 * liquidity, inventory, maxInventory, bestBid, bestAsk)
}

export function computeNaiveQuotes(
  midTick: number, halfSpreadTicks: number, inventory: number, maxInventory?: number,
  bestBid?: number | null, bestAsk?: number | null,
): Quotes {
  if (!positive(midTick) || !positive(halfSpreadTicks)) throw new RangeError('Invalid fixed spread')
  return passive(midTick, 2 * halfSpreadTicks, inventory, maxInventory, bestBid, bestAsk)
}

function validateHorizons(values: readonly number[]) {
  if (!Array.isArray(values)) throw new RangeError('Expected horizons')
  let previous = 0
  for (const v of values) {
    if (!Number.isFinite(v) || v < previous) throw new RangeError('Expected sorted nonnegative horizons')
    previous = v
  }
}

// Right-continuous event mids, including all events tied at the query time.
// Both inputs are chronological, so each horizon needs just one forward scan.
export function computeMarkoutCurve(
  fills: readonly MakerFill[], mids: readonly MidPoint[], endTime: number,
  markoutHorizonsSec: readonly number[] = horizons,
): MarkoutPoint[] {
  validateHorizons(markoutHorizonsSec)
  if (!Number.isFinite(endTime) || endTime < 0 || !Array.isArray(mids) || mids[0]?.timestamp !== 0 ||
      !Array.isArray(fills)) throw new RangeError('Invalid markout path')
  let last = 0
  for (const m of mids) {
    if (!m || !positive(m.midTick) || !Number.isFinite(m.timestamp) ||
        m.timestamp < last || m.timestamp > endTime) throw new RangeError('Invalid reference mid')
    last = m.timestamp
  }
  last = 0
  for (const f of fills) {
    if (!f || !validSide(f.side) || !quantity(f.qty) || !quantity(f.priceTick) || !positive(f.preTradeMid) ||
        !Number.isFinite(f.timestamp) || f.timestamp < last || f.timestamp > endTime) {
      throw new RangeError('Invalid fill')
    }
    last = f.timestamp
  }
  return markoutHorizonsSec.map(horizonSec => {
    let index = 0
    let volume = 0
    let spread = 0
    let drift = 0
    let value = 0
    for (const f of fills) {
      const t = f.timestamp + horizonSec
      if (t > endTime) break
      while (index + 1 < mids.length && mids[index + 1].timestamp <= t) index++
      const mid = mids[index].midTick
      const signed = f.side === 'BUY' ? f.qty : -f.qty
      spread += signed * (f.preTradeMid - f.priceTick)
      drift += signed * (mid - f.preTradeMid)
      value += signed * (mid - f.priceTick)
      volume += f.qty
    }
    return {
      horizonSec, volume, realizedHalfSpread: volume ? spread / volume : null,
      adverseDrift: volume ? drift / volume : null, markout: volume ? value / volume : null,
    }
  })
}

type Top = Pick<DepthSnapshot, 'bids' | 'asks'>

// A missing side is worse than any quoted price. At equality both indicator
// terms contribute, giving the signed change in size at the same price.
export function computeOFI(before: Top, after: Top): number {
  function change(side: 'bids' | 'asks') {
    if (!Array.isArray(before?.[side]) || !Array.isArray(after?.[side])) throw new RangeError('Missing L1')
    const a = before[side][0]
    const b = after[side][0]
    for (const level of [a, b]) {
      if (level !== undefined && (!level || !quantity(level.qty) || !quantity(level.priceTick))) {
        throw new RangeError('Bad L1')
      }
    }
    if (!a) return b?.qty ?? 0
    if (!b) return -a.qty
    const move = (side === 'bids' ? 1 : -1) * (b.priceTick - a.priceTick)
    return (move >= 0 ? b.qty : 0) - (move <= 0 ? a.qty : 0)
  }
  return change('bids') - change('asks')
}

export class VpinTracker {
  private buy = 0
  private sell = 0
  private readonly imbalances: number[] = []
  private completed = 0
  private sum = 0

  constructor(private readonly volume: number, private readonly window: number) {
    if (!quantity(volume) || !quantity(window) || !quantity(volume * window)) {
      throw new RangeError('Invalid VPIN bucket or window')
    }
  }

  get value(): number | null {
    return this.completed ? this.sum / (this.imbalances.length * this.volume) : null
  }

  get bucketCount() { return this.completed }
  get partial() { return { buy: this.buy, sell: this.sell } }

  add(trade: Pick<Trade, 'aggressorSide' | 'qty'>) {
    if (!trade || !validSide(trade.aggressorSide) || !quantity(trade.qty)) {
      throw new RangeError('Invalid aggressive trade')
    }
    let { qty } = trade
    while (qty > 0) {
      const take = Math.min(qty, this.volume - this.buy - this.sell)
      if (trade.aggressorSide === 'BUY') this.buy += take
      else this.sell += take
      qty -= take
      if (this.buy + this.sell === this.volume) {
        const index = this.completed++ % this.window
        this.sum -= this.imbalances[index] ?? 0
        this.imbalances[index] = Math.abs(this.buy - this.sell)
        this.sum += this.imbalances[index]
        this.buy = this.sell = 0
      }
    }
  }
}

function validateAndBuildShocks(c: Lab2Config): ManualShock[] {
  if (!c || !Array.isArray(c.mu) || ![c.alpha, c.beta].every(m => Array.isArray(m) && m.every(Array.isArray)) ||
      ![c.initialBook?.bids, c.initialBook?.asks].every(levels =>
        Array.isArray(levels) && levels.every(l => Array.isArray(l?.quantities)))) {
    throw new RangeError('Malformed order flow or initial book')
  }
  const limit = c.maxEvents ?? 8000
  if (!Number.isFinite(c.offsetProbability) || !quantity(limit) ||
      ![c.duration, c.tickSize, c.volatility, c.riskAversion, c.kappa, c.tauMin, c.tauEff,
        c.halfSpreadTicks].every(positive) || ![c.fps, c.quoteQty, c.maxInventory].every(quantity) ||
      (c.horizon !== 'finite' && c.horizon !== 'stationary') ||
      !Array.isArray(c.toxicFlow) || (c.manualShocks !== undefined && !Array.isArray(c.manualShocks)) ||
      Math.ceil(c.duration * c.fps) >= 2 ** 32 - 1) throw new RangeError('Invalid maker settings')
  if (c.markoutHorizonsSec !== undefined) validateHorizons(c.markoutHorizonsSec)
  const pulses = [...(c.manualShocks ?? [])]
  for (const burst of c.toxicFlow) {
    if (!burst || !validSide(burst.direction) || !Number.isFinite(burst.startTime) ||
        burst.startTime < 0 || !Number.isFinite(burst.endTime) || burst.endTime < burst.startTime ||
        !positive(burst.intervalSec) || !quantity(burst.qty)) throw new RangeError('Invalid toxic burst')
    const type = burst.direction === 'BUY' ? 'MARKET_SWEEP_BUY' : 'MARKET_SWEEP_SELL'
    // Include one extra pulse to allow the Hawkes engine to detect truncation.
    for (let k = 0; k <= limit; k++) {
      const timestamp = burst.startTime + k * burst.intervalSec
      if (timestamp > Math.min(burst.endTime, c.duration)) break
      pulses.push({ timestamp, type, qty: burst.qty })
    }
  }
  return pulses
}

function seed(c: Lab2Config) {
  const book = new OrderBook()
  book.seedInitialBook(c.initialBook)
  return book
}

// External order ids are those on the shared M1 tape. Initial ids agree by
// construction. Every later LO has a local id because MM orders consume ids.
function replay(book: OrderBook, entry: TapeEntry, ids?: Map<number, number>): Trade[] {
  switch (entry.action) {
    case 'limit': {
      const result = book.submitLimitOrder(entry.order)
      ids?.set(entry.result.orderId, result.orderId)
      return result.trades
    }
    case 'market':
      return book.submitMarketOrder(entry.order).trades
    case 'cancel':
      for (const { orderId } of entry.cancellations) {
        book.cancelOrder(ids?.get(orderId) ?? orderId, entry.timestamp)
      }
      return []
    case 'noop':
      return []
  }
}

// Read the BBO as if we had removed our order, without losing its FIFO rank.
// At most one level on each side can consist solely of our own liquidity.
function externalBest(levels: DepthSnapshot['bids'], live: QueuePosition | null) {
  const ownLevel = live && live.priceTick === levels[0]?.priceTick && live.qty === live.levelTotalQty
  return levels[ownLevel ? 1 : 0]?.priceTick ?? null
}

function maker(c: Lab2Config, model: 'naive' | 'avellanedaStoikov', initialMid: number) {
  const book = seed(c)
  const ids = new Map<number, number>()
  const fills: MakerFill[] = []
  let inventory = 0
  let cash = 0
  let spreadCapture = 0
  let inventoryDrag = 0
  let maxAbsInventory = 0
  let bidId: number | undefined
  let askId: number | undefined
  let quotes: Quotes

  function requote(midTick: number, timestamp: number) {
    const bid = bidId === undefined ? null : book.getQueuePosition(bidId)
    const ask = askId === undefined ? null : book.getQueuePosition(askId)
    const { bids, asks } = book.getDepthSnapshot(2)
    const bestBid = externalBest(bids, bid)
    const bestAsk = externalBest(asks, ask)
    const tau = c.horizon === 'finite' ? Math.max(c.tauMin, c.duration - timestamp) : c.tauEff
    quotes = model === 'naive'
      ? computeNaiveQuotes(midTick, c.halfSpreadTicks, inventory, c.maxInventory, bestBid, bestAsk)
      : computeAvellanedaStoikovQuotes({
        midTick, inventory, bestBid, bestAsk, maxInventory: c.maxInventory,
        gamma: c.riskAversion, sigma: c.volatility, kappa: c.kappa, tau,
      })
    function retain(id: number | undefined, live: QueuePosition | null, priceTick: number | null, qty: number) {
      if (live && live.priceTick === priceTick && live.qty === qty) return id
      if (live && id !== undefined) book.cancelOrder(id, timestamp)
    }
    function post(side: Side, priceTick: number | null, qty: number) {
      if (priceTick === null) return
      const order = book.submitLimitOrder({ side, priceTick, qty, timestamp, owner: 'MM' })
      if (order.filledQty) throw new Error('Marketable maker quote')
      return order.orderId
    }
    // Cancel both obsolete sides before posting either replacement to avoid self-trades.
    const bidQty = Math.min(c.quoteQty, c.maxInventory - inventory)
    const askQty = Math.min(c.quoteQty, c.maxInventory + inventory)
    bidId = retain(bidId, bid, quotes.bidTick, bidQty)
    askId = retain(askId, ask, quotes.askTick, askQty)
    bidId ??= post('BUY', quotes.bidTick, bidQty)
    askId ??= post('SELL', quotes.askTick, askQty)
  }
  requote(initialMid, 0)

  function apply(entry: TapeEntry, preTradeMid: number, nextMid: number) {
    const previous = inventory
    for (const trade of replay(book, entry, ids)) {
      const { passiveOrderId, priceTick, qty, timestamp } = trade
      if (passiveOrderId !== bidId && passiveOrderId !== askId) continue
      const side = passiveOrderId === bidId ? 'BUY' : 'SELL'
      const signed = side === 'BUY' ? qty : -qty
      fills.push({ timestamp, side, priceTick, qty, preTradeMid })
      inventory += signed
      cash -= signed * priceTick
      spreadCapture += signed * (preTradeMid - priceTick)
      maxAbsInventory = Math.max(maxAbsInventory, Math.abs(inventory))
    }
    inventoryDrag += inventory * (nextMid - preTradeMid)
    if (inventory !== previous || nextMid !== preTradeMid ||
        (model === 'avellanedaStoikov' && c.horizon === 'finite')) requote(nextMid, entry.timestamp)
  }

  function snapshot(mid: number): MakerFrame {
    const totalPnL = cash + inventory * mid
    const totalPnLCurrency = totalPnL * c.tickSize
    if (!Number.isSafeInteger(cash) || !Number.isFinite(totalPnLCurrency) ||
        !Number.isSafeInteger(totalPnL * 2)) throw new RangeError('Maker account out of range')
    return { ...quotes, inventory, cash, spreadCapture, inventoryDrag, totalPnL, totalPnLCurrency }
  }

  function finish(frames: Lab2Frame[], path: MidPoint[], endTime: number): MakerResult {
    book.assertInvariants()
    // Frame-step population moments on the nominal grid, normalized to one second.
    const changes = frames.slice(1).map((f, i) => f[model].totalPnL - frames[i][model].totalPnL)
    const n = Math.max(1, changes.length)
    const mean = changes.reduce((sum, x) => sum + x, 0) / n
    const stepStd = Math.sqrt(changes.reduce((sum, x) => sum + (x - mean) ** 2, 0) / n)
    const scale = Math.sqrt(c.fps)
    return {
      fills, volumes: book.volumes, terminal: frames[frames.length - 1][model], maxAbsInventory,
      fillCount: fills.length, pnlStd: stepStd * scale, sharpe: stepStd > 0 ? (mean / stepStd) * scale : 0,
      markoutCurve: computeMarkoutCurve(fills, path, endTime, c.markoutHorizonsSec),
    }
  }
  return { apply, snapshot, finish }
}

export function runLab2MarketMaking(c: Lab2Config): Lab2Result {
  const manualShocks = validateAndBuildShocks(c)
  const vpin = new VpinTracker(c.vpinBucketVolume, c.vpinWindowBuckets)
  // Price discovery, L1 OFI and prints for VPIN belong to the common external
  // market. Neither maker's own quote can move its mark or the other's tape.
  const reference = seed(c)
  let top = reference.getDepthSnapshot(1)
  if (top.bestBid === null && top.bestAsk === null) throw new RangeError('Missing initial price')
  let mid = top.midPriceTick ?? (top.bestBid !== null ? top.bestBid + 0.5 : top.bestAsk! - 0.5)
  const { tape, endTime, rho, isStationary, truncated } = runLab1Cascade({
    ...c, manualShocks, fps: 1, depthLevels: 1, trackedOrderId: 1,
  })
  const naive = maker(c, 'naive', mid)
  const as = maker(c, 'avellanedaStoikov', mid)
  const midPath = [{ timestamp: 0, midTick: mid }]
  const frames: Lab2Frame[] = []
  let cumulativeOfi = 0
  let eventCount = 0
  let vpinSum = 0
  let observations = 0
  let peakVpin: number | null = null

  function sample(timestamp: number) {
    let ofi = 0
    while (eventCount < tape.length && tape[eventCount].timestamp <= timestamp) {
      const entry = tape[eventCount++]
      for (const trade of replay(reference, entry)) vpin.add(trade)
      const next = reference.getDepthSnapshot(1)
      ofi += computeOFI(top, next)
      top = next
      const nextMid = top.midPriceTick ?? mid
      naive.apply(entry, mid, nextMid)
      as.apply(entry, mid, nextMid)
      mid = nextMid
      midPath.push({ timestamp: entry.timestamp, midTick: mid })
    }
    cumulativeOfi += ofi
    if (vpin.value !== null) {
      observations++
      vpinSum += vpin.value
      peakVpin = Math.max(peakVpin ?? 0, vpin.value)
    }
    frames.push({
      timestamp, eventCount, midTick: mid, ofi, cumulativeOfi, vpin: vpin.value,
      naive: naive.snapshot(mid), avellanedaStoikov: as.snapshot(mid),
    })
  }
  for (let i = 0; i / c.fps < endTime; i++) sample(i / c.fps)
  sample(endTime)
  reference.assertInvariants()
  return {
    tape, midPath, frames, endTime, rho, isStationary, truncated, peakVpin,
    meanVpin: observations ? vpinSum / observations : null,
    naive: naive.finish(frames, midPath, endTime), avellanedaStoikov: as.finish(frames, midPath, endTime),
  }
}
