import type {
  CancelResult, DepthLevel, DepthSnapshot, Execution, InitialBook, LimitOrder, LimitResult,
  MarketOrder, MarketResult, OrderId, QueuePosition, RestingOrder, Side, Trade, VolumeLedger,
} from './types'

interface Level {
  priceTick: number
  side: Side
  totalQty: number
  count: number
  better?: Level
  worse?: Level
  head?: OrderNode
  tail?: OrderNode
}

interface OrderNode extends RestingOrder {
  level: Level
  prev?: OrderNode
  next?: OrderNode
}

interface Account {
  original: number
  aggressive: number
  passive: number
  canceled: number
  unfilled: number
}

function positive(value: number): void {
  if (!Number.isSafeInteger(value) || value <= 0) throw new RangeError('Expected a positive safe integer')
}

function check(valid: boolean, message: string): void {
  if (!valid) throw new Error(message)
}

function better(side: Side, a: number, b: number): boolean {
  return side === 'BUY' ? a > b : a < b
}

/**
 * Price levels and orders within each level are both doubly linked.
 * New price search is O(levels). Removing any indexed node, including
 * the last order at an interior price, is O(1).
 */
export class OrderBook {
  private readonly best: Partial<Record<Side, Level>> = {}
  private readonly orderIndex = new Map<OrderId, OrderNode>()
  private readonly accounts: Account[] = []
  private clock = -Infinity
  private readonly ledger: VolumeLedger = {
    initialQty: 0, totalLimitSubmittedQty: 0, currentRestingQty: 0,
    totalCanceledQty: 0, totalPassiveFilledQty: 0, totalAggressiveFilledQty: 0,
  }

  get volumes(): VolumeLedger {
    return { ...this.ledger }
  }

  private advance(timestamp: number): void {
    if (!Number.isFinite(timestamp) || timestamp < this.clock) throw new RangeError('Invalid book time')
    this.clock = timestamp
  }

  private open(order: MarketOrder, limit: boolean): number {
    positive(order.qty)
    if (order.side !== 'BUY' && order.side !== 'SELL') throw new RangeError('Invalid side')
    if (limit) positive(this.ledger.initialQty + this.ledger.totalLimitSubmittedQty + order.qty)
    this.advance(order.timestamp)
    return this.accounts.push({ original: order.qty, aggressive: 0, passive: 0, canceled: 0, unfilled: 0 })
  }

  private findOrInsert(side: Side, priceTick: number): Level {
    let upper: Level | undefined
    let lower = this.best[side]
    while (lower && better(side, lower.priceTick, priceTick)) {
      upper = lower
      lower = lower.worse
    }
    if (lower?.priceTick === priceTick) return lower
    const level: Level = { side, priceTick, better: upper, worse: lower, totalQty: 0, count: 0 }
    if (upper) upper.worse = level
    else this.best[side] = level
    if (lower) lower.better = level
    return level
  }

  private rest(order: RestingOrder): void {
    const level = this.findOrInsert(order.side, order.priceTick)
    const node: OrderNode = { ...order, level, prev: level.tail, next: undefined }
    if (level.tail) level.tail.next = node
    else level.head = node
    level.tail = node
    level.count++
    level.totalQty += node.qty
    this.ledger.currentRestingQty += node.qty
    this.orderIndex.set(node.orderId, node)
  }

  private reduce(node: OrderNode, qty: number): void {
    const { level, prev, next } = node
    level.totalQty -= qty
    this.ledger.currentRestingQty -= qty
    node.qty -= qty
    if (node.qty) return
    this.orderIndex.delete(node.orderId)
    if (prev) prev.next = next
    else level.head = next
    if (next) next.prev = prev
    else level.tail = prev
    if (--level.count) return
    if (level.better) level.better.worse = level.worse
    else this.best[level.side] = level.worse
    if (level.worse) level.worse.better = level.better
  }

  private execute(order: MarketOrder, limit?: number): Execution {
    const orderId = this.open(order, limit !== undefined)
    const opposite = order.side === 'BUY' ? 'SELL' : 'BUY'
    const trades: Trade[] = []
    let remaining = order.qty
    while (remaining > 0) {
      const level = this.best[opposite]
      if (!level || (limit !== undefined && better(order.side, level.priceTick, limit))) break
      const maker = level.head!
      const qty = Math.min(remaining, maker.qty)
      trades.push({
        timestamp: order.timestamp, priceTick: level.priceTick, qty,
        passiveOrderId: maker.orderId, aggressiveOrderId: orderId, aggressorSide: order.side,
      })
      this.accounts[maker.orderId - 1].passive += qty
      this.ledger.totalPassiveFilledQty += qty
      this.reduce(maker, qty)
      remaining -= qty
    }
    const filledQty = order.qty - remaining
    this.accounts[orderId - 1].aggressive = filledQty
    this.ledger.totalAggressiveFilledQty += filledQty
    return { orderId, trades, filledQty }
  }

  submitLimitOrder(order: LimitOrder): LimitResult {
    positive(order.priceTick)
    const result = this.execute(order, order.priceTick)
    const restingQty = order.qty - result.filledQty
    if (restingQty) {
      this.rest({ ...order, orderId: result.orderId, qty: restingQty })
      this.ledger.totalLimitSubmittedQty += restingQty
    }
    const status = !restingQty ? 'FILLED' : result.filledQty ? 'PARTIALLY_FILLED' : 'RESTING'
    return { ...result, restingQty, status }
  }

  submitMarketOrder(order: MarketOrder): MarketResult {
    const result = this.execute(order)
    const unfilledQty = order.qty - result.filledQty
    this.accounts[result.orderId - 1].unfilled = unfilledQty
    const value = result.trades.reduce((sum, t) => sum + t.qty * t.priceTick, 0)
    return { ...result, unfilledQty, avgPriceTick: result.filledQty ? value / result.filledQty : null }
  }

  cancelOrder(orderId: OrderId, timestamp: number): CancelResult {
    this.advance(timestamp)
    const node = this.orderIndex.get(orderId)
    if (!node) return { canceled: false, canceledQty: 0 }
    const { qty, priceTick, side } = node
    this.accounts[orderId - 1].canceled = qty
    this.ledger.totalCanceledQty += qty
    this.reduce(node, qty)
    return { canceled: true, canceledQty: qty, priceTick, side }
  }

  getQueuePosition(orderId: OrderId): QueuePosition | null {
    const node = this.orderIndex.get(orderId)
    if (!node) return null
    let aheadQty = 0
    let aheadCount = 0
    for (let prev = node.prev; prev; prev = prev.prev) {
      aheadQty += prev.qty
      aheadCount++
    }
    return {
      priceTick: node.priceTick, side: node.side, qty: node.qty,
      aheadQty, aheadCount, levelTotalQty: node.level.totalQty,
    }
  }

  /** Zero-based rank in price-time order, clamped to the last available order. */
  orderAtRank(side: Side, rank: number): OrderId | undefined {
    if (!Number.isSafeInteger(rank) || rank < 0) throw new RangeError('Invalid rank')
    let level = this.best[side]
    if (!level) return undefined
    while (rank >= level.count && level.worse) {
      rank -= level.count
      level = level.worse
    }
    let node = level.head!
    while (rank-- > 0 && node.next) node = node.next
    return node.orderId
  }

  getDepthSnapshot(maxLevels: number): DepthSnapshot {
    positive(maxLevels)
    const depth = (side: Side) => {
      const levels: DepthLevel[] = []
      let cumulativeQty = 0
      for (let l = this.best[side]; l && levels.length < maxLevels; l = l.worse) {
        cumulativeQty += l.totalQty
        levels.push({ priceTick: l.priceTick, qty: l.totalQty, cumulativeQty, orderCount: l.count })
      }
      return levels
    }
    const bestBid = this.best.BUY?.priceTick ?? null
    const bestAsk = this.best.SELL?.priceTick ?? null
    const spreadTicks = bestBid !== null && bestAsk !== null ? bestAsk - bestBid : null
    return {
      bids: depth('BUY'), asks: depth('SELL'), bestBid, bestAsk, spreadTicks,
      midPriceTick: bestBid !== null && spreadTicks !== null ? bestBid + spreadTicks / 2 : null,
    }
  }

  /** IDs follow input order, bids first. Validate the entire seed before mutation. */
  seedInitialBook(config: InitialBook): void {
    if (this.accounts.length) throw new Error('Seed requires an unused book')
    const timestamp = config.timestamp ?? 0
    let total = 0
    let bid = 0
    let ask = Infinity
    for (const side of ['BUY', 'SELL'] as const) {
      for (const { priceTick, quantities } of side === 'BUY' ? config.bids : config.asks) {
        positive(priceTick)
        positive(quantities.length)
        if (side === 'BUY') bid = Math.max(bid, priceTick)
        else ask = Math.min(ask, priceTick)
        for (const qty of quantities) {
          positive(qty)
          total += qty
          positive(total)
        }
      }
    }
    if (bid >= ask) throw new RangeError('Crossed or locked initial book')
    this.advance(timestamp)
    for (const side of ['BUY', 'SELL'] as const) {
      for (const { priceTick, quantities } of side === 'BUY' ? config.bids : config.asks) {
        for (const qty of quantities) {
          const order = { side, priceTick, qty, timestamp }
          this.rest({ ...order, orderId: this.open(order, true) })
          this.ledger.initialQty += qty
        }
      }
    }
  }

  assertInvariants(): void {
    const { BUY, SELL } = this.best
    check(!BUY || !SELL || BUY.priceTick < SELL.priceTick, 'Locked or crossed book')
    let resting = 0
    let count = 0
    for (const side of ['BUY', 'SELL'] as const) {
      let previous: Level | undefined
      for (let l = this.best[side]; l; l = l.worse) {
        positive(l.priceTick)
        check(l.side === side && l.better === previous, 'Broken price links')
        check(!previous || better(side, previous.priceTick, l.priceTick), 'Invalid price priority')
        let prev: OrderNode | undefined
        let qty = 0
        let size = 0
        for (let n = l.head; n; n = n.next) {
          positive(n.qty)
          positive(n.orderId)
          check(n.level === l && n.side === side && n.priceTick === l.priceTick, 'Wrong level')
          check(n.prev === prev && this.orderIndex.get(n.orderId) === n, 'Broken FIFO/index')
          check(n.orderId <= this.accounts.length && Number.isFinite(n.timestamp), 'Invalid order')
          check(!prev || (prev.orderId < n.orderId && prev.timestamp <= n.timestamp), 'Lost priority')
          qty += n.qty
          size++
          prev = n
        }
        check(prev === l.tail && size === l.count && qty > 0 && qty === l.totalQty, 'Bad depth')
        previous = l
        resting += qty
        count += size
      }
    }
    check(count === this.orderIndex.size, 'Orphan index entry')
    let aggressive = 0
    let passive = 0
    let canceled = 0
    for (let i = 0; i < this.accounts.length; i++) {
      const a = this.accounts[i]
      const live = this.orderIndex.get(i + 1)?.qty ?? 0
      check(a.original === a.aggressive + a.passive + a.canceled + live + a.unfilled, 'Order imbalance')
      aggressive += a.aggressive
      passive += a.passive
      canceled += a.canceled
    }
    const v = this.ledger
    check(aggressive === v.totalAggressiveFilledQty && passive === v.totalPassiveFilledQty &&
      passive === aggressive, 'Unpaired trades')
    check(resting === v.currentRestingQty && canceled === v.totalCanceledQty &&
      v.initialQty + v.totalLimitSubmittedQty === resting + canceled + passive, 'Book imbalance')
  }
}
