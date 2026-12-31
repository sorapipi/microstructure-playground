import { HawkesState, simulateHawkesOrderFlow } from './hawkesOrderFlow'
import { OrderBook } from './orderBook'
import { Prng } from './prng'
import type { CascadeFrame, FlowEvent, Lab1Config, Lab1Result, Side, TapeEntry } from './types'

function applyEvent(
  event: FlowEvent, book: OrderBook, rng: Prng, config: Lab1Config, lastBid: number,
): TapeEntry {
  const { timestamp, channel, shock } = event
  const side: Side = channel % 2 === 0 ? 'BUY' : 'SELL'
  if (channel < 2) {
    const { bestBid, bestAsk } = book.getDepthSnapshot(1)
    if (side === 'BUY' && bestBid === null && bestAsk === 1) {
      // The flow pulse still excites the kernel, but no positive tick can rest.
      return { ...event, action: 'noop', reason: 'noValidPassivePrice' }
    }
    const offset = Math.min(config.maxOffsetTicks, rng.nextGeometric(config.offsetProbability))
    // Restore only on an actual LO arrival. If both sides are gone use the
    // last observed bid as anchor. No synthetic replenishment between pulses.
    const bid = bestBid ?? (bestAsk === null ? lastBid : bestAsk - 1)
    const ask = bestAsk ?? bid + 1
    // Quote one tick inside a wide spread before applying the outward offset.
    const improvement = ask - bid > 1 ? 1 : 0
    const priceTick = side === 'BUY' ? Math.max(1, bid + improvement - offset) : ask - improvement + offset
    const order = { side, timestamp, priceTick, qty: config.lotSize }
    return { ...event, action: 'limit', order, result: book.submitLimitOrder(order) }
  }
  if (channel < 4) {
    const count = shock && 'count' in shock ? shock.count : 1
    const cancellations = []
    for (let i = 0; i < count; i++) {
      // Geometric rank favors the front of the price-time queue.
      const orderId = book.orderAtRank(side, rng.nextGeometric(0.55))
      if (orderId === undefined) break
      cancellations.push({ orderId, ...book.cancelOrder(orderId, timestamp) })
    }
    return { ...event, action: 'cancel', cancellations }
  }
  const qty = shock && 'qty' in shock ? shock.qty : config.lotSize
  const order = { side, timestamp, qty }
  return { ...event, action: 'market', order, result: book.submitMarketOrder(order) }
}

export function runLab1Cascade(config: Lab1Config): Lab1Result {
  const { fps, depthLevels, trackedOrderId, lotSize, maxOffsetTicks, offsetProbability } = config
  if (![fps, depthLevels, trackedOrderId, lotSize].every(x => Number.isSafeInteger(x) && x > 0) ||
      !Number.isSafeInteger(maxOffsetTicks) || maxOffsetTicks < 0 ||
      !(offsetProbability > 0 && offsetProbability <= 1) || (config.initialBook.timestamp ?? 0) > 0) {
    throw new RangeError('Invalid cascade settings')
  }
  const book = new OrderBook()
  book.seedInitialBook(config.initialBook)
  book.assertInvariants()
  const { events, ...flow } = simulateHawkesOrderFlow(config)
  const rng = new Prng(config.seed ^ 0x51ed270b)
  const state = new HawkesState(config)
  const tape: TapeEntry[] = []
  const frames: CascadeFrame[] = []
  let lastBid = book.getDepthSnapshot(1).bestBid ?? 1

  // Replay jumps through each frame boundary, including shocks exactly on it.
  function sample(timestamp: number): void {
    while (tape.length < events.length && events[tape.length].timestamp <= timestamp) {
      const event = events[tape.length]
      tape.push(applyEvent(event, book, rng, config, lastBid))
      state.jump(event.timestamp, event.channel)
      lastBid = book.getDepthSnapshot(1).bestBid ?? lastBid
    }
    frames.push({
      ...book.getDepthSnapshot(depthLevels), timestamp, eventCount: tape.length,
      queue: book.getQueuePosition(trackedOrderId), intensity: state.at(timestamp),
    })
  }

  const frameCount = Math.ceil(flow.endTime * fps)
  if (!Number.isSafeInteger(frameCount) || frameCount >= 2 ** 32 - 1) throw new RangeError('Too many frames')
  for (let i = 0; i < frameCount && i / fps < flow.endTime; i++) sample(i / fps)
  sample(flow.endTime)
  book.assertInvariants()
  return { ...flow, frames, tape, trackedOrderId, volumes: book.volumes }
}
