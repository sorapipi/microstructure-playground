import { LAB4_DEFAULTS } from './presets'
import { simulateObservations } from './stylizedFacts'
import type { CsvParseResult, MicrostructureObservationStream, SampleKind } from './types'

// Read one logical row at a time. Stop before tokenizing the discarded tail.
function* rows(text: string, limit: number) {
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0
  let count = 0
  while (i < text.length) {
    while (i < text.length && /\s/.test(text[i])) i++
    if (i === text.length) break
    if (count > limit) { yield []; return }
    const row: string[] = []
    for (;;) {
      while (text[i] === ' ' || text[i] === '\t') i++
      let value = ''
      if (text[i] === '"') {
        i++
        for (;;) {
          const end = text.indexOf('"', i)
          if (end < 0) throw new RangeError('Unclosed CSV quote at row ' + (count + 1))
          value += text.slice(i, end)
          i = end + 1
          if (text[i] !== '"') break
          value += '"'
          i++
        }
        while (text[i] === ' ' || text[i] === '\t') i++
      } else {
        const start = i
        while (i < text.length && !/[,\r\n"]/.test(text[i])) i++
        value = text.slice(start, i)
      }
      row.push(value.trim())
      if (i === text.length || text[i] === '\r' || text[i] === '\n') break
      if (text[i++] !== ',') throw new RangeError('Malformed CSV quote at row ' + (count + 1))
    }
    count++
    yield row
  }
}

const aliases = {
  time: ['timestamp', 'time', 'ts', 't', 'seconds', 'timesec', 'timestampsec', 'eventtime'],
  bid: ['bidpx', 'bid', 'bidprice', 'bestbid', 'bestbidprice'],
  ask: ['askpx', 'ask', 'askprice', 'bestask', 'bestaskprice'],
  bids: ['bidsz', 'bidsize', 'bidqty', 'bidvolume', 'bidquantity', 'bestbidsize', 'bestbidqty'],
  asks: ['asksz', 'asksize', 'askqty', 'askvolume', 'askquantity', 'bestasksize', 'bestaskqty'],
  trade: ['tradepx', 'tradeprice', 'lastprice', 'lastpx'],
  volume: ['tradesz', 'tradesize', 'tradeqty', 'tradevolume', 'lastsize'],
  sign: ['tradesign', 'tradeside', 'sign', 'aggressor', 'aggressorside', 'direction'],
  type: ['type', 'event', 'eventtype', 'action', 'ordertype'],
  side: ['side', 'orderside', 'direction'],
  price: ['price', 'px', 'pricetick'],
  size: ['size', 'sz', 'qty', 'volume', 'quantity'],
}
type Field = keyof typeof aliases
function columns(header: string[]) {
  const names = header.map(x => x.toLowerCase().replace(/[ _-]/g, ''))
  if (names.includes('') || new Set(names).size !== names.length) throw new RangeError('Invalid CSV header')
  const indices = {} as Record<Field, number>
  for (const key of Object.keys(aliases) as Field[]) {
    const matches = names.filter(n => aliases[key].includes(n))
    if (matches.length > 1) throw new RangeError('Ambiguous CSV column ' + key)
    indices[key] = names.indexOf(matches[0])
  }
  return indices
}

// Aggregate by price because the event schema has no passive order ids.
// The last price in the sorted array is the best on either side.
class Ladder {
  private prices: number[] = []
  private quantities = new Map<number, number>()
  constructor(private direction: number) {}
  get best() { return this.prices.at(-1) }
  get size() { return this.quantities.get(this.best!)! }

  change(price: number, delta: number, row: number) {
    const current = this.quantities.get(price) ?? 0
    const sum = current + delta
    // Decimal sizes leave binary round-off. Never keep or reject such dust.
    const next = Math.abs(sum) <= 1e-9 * Math.max(current, Math.abs(delta)) ? 0 : sum
    if (next < 0 || !Number.isFinite(next)) throw new RangeError('Invalid level quantity at row ' + row)
    if (!current || !next) {
      let lo = 0, hi = this.prices.length
      while (lo < hi) {
        const m = (lo + hi) >>> 1
        if ((this.prices[m] - price) * this.direction < 0) lo = m + 1
        else hi = m
      }
      if (next) this.prices.splice(lo, 0, price)
      else this.prices.splice(lo, 1)
    }
    if (next) this.quantities.set(price, next)
    else this.quantities.delete(price)
  }
}

function side(value: string, row: number) {
  if (/^(buy|bid|b|\+?1)$/i.test(value)) return 1
  if (/^(sell|ask|s|a|-1)$/i.test(value)) return -1
  throw new RangeError('Invalid side or sign at row ' + row)
}

/** Throws RangeError on invalid retained records. Market/trade rows are
 * aggressor prints. Consume visible opposite liquidity, allowing trade-only feeds. */
export function parseMicrostructureCsv(csvText: string, { maxRows = 50_000 }: { maxRows?: number } = {}): CsvParseResult {
  if (typeof csvText !== 'string' || !Number.isSafeInteger(maxRows) || maxRows <= 0) {
    throw new RangeError('Expected CSV text and positive integer maxRows')
  }
  const records = rows(csvText, maxRows)
  const header = records.next().value
  if (!header) throw new RangeError('Missing CSV header')
  const col = columns(header)
  const l1 = [col.bid, col.ask, col.bids, col.asks].every(i => i >= 0)
  const events = [col.type, col.side, col.price, col.size].every(i => i >= 0)
  if (col.time < 0 || (!l1 && !events)) throw new RangeError('Unknown CSV schema')
  const tradeFields = [col.trade, col.volume, col.sign]
  if (l1 && tradeFields.some(i => i >= 0) && tradeFields.some(i => i < 0)) {
    throw new RangeError('Expected trade price, size and sign together')
  }
  const observations: MicrostructureObservationStream = { quotes: [], trades: [], eventTimestamps: [] }
  const { quotes, trades, eventTimestamps } = observations
  const bids = new Ladder(1), asks = new Ladder(-1)
  const warnings: string[] = []
  let truncated = false
  for (const row of records) {
    if (!row.length) {
      truncated = true
      warnings.push('Truncated after ' + maxRows + ' data rows')
      break
    }
    const n = eventTimestamps.length + 2
    if (row.length !== header.length) throw new RangeError('Wrong column count at row ' + n)
    const number = (key: Field) => {
      const token = row[col[key]]
      const x = Number(token)
      if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(token) ||
          !Number.isFinite(x) || (key !== 'time' && x <= 0)) throw new RangeError('Invalid ' + key + ' at row ' + n)
      return x
    }
    const timestamp = number('time')
    if (timestamp < (eventTimestamps.at(-1) ?? -Infinity)) throw new RangeError('Decreasing timestamp at row ' + n)
    eventTimestamps.push(timestamp)
    if (l1) {
      const bidPrice = number('bid'), askPrice = number('ask')
      if (bidPrice >= askPrice) throw new RangeError('Crossed or locked quote at row ' + n)
      quotes.push({ timestamp, bidPrice, askPrice, bidQty: number('bids'), askQty: number('asks') })
      if (tradeFields.some(i => row[i])) {
        trades.push({ timestamp, price: number('trade'), qty: number('volume'), sign: side(row[col.sign], n) })
      }
      continue
    }
    const sign = side(row[col.side], n)
    const own = sign === 1 ? bids : asks
    const opposite = sign === 1 ? asks : bids
    const price = number('price'), qty = number('size')
    const type = row[col.type].toLowerCase()
    if (['limit', 'add', 'lo', 'new', 'l'].includes(type)) own.change(price, qty, n)
    else if (['cancel', 'delete', 'cx', 'c'].includes(type)) own.change(price, -qty, n)
    else if (['trade', 'market', 'mo', 'execute', 'execution', 't', 'm'].includes(type)) {
      trades.push({ timestamp, price, qty, sign })
      let remaining = qty
      while (remaining > 0 && opposite.best !== undefined && sign * (price - opposite.best) >= 0) {
        const take = Math.min(remaining, opposite.size)
        opposite.change(opposite.best, -take, n)
        remaining -= take
      }
    } else throw new RangeError('Unknown event type at row ' + n)
    if (bids.best !== undefined && asks.best !== undefined) {
      if (bids.best >= asks.best) throw new RangeError('Crossed or locked book at row ' + n)
      quotes.push({ timestamp, bidPrice: bids.best, askPrice: asks.best, bidQty: bids.size, askQty: asks.size })
    }
  }
  if (!eventTimestamps.length) throw new RangeError('CSV has no data')
  if (!quotes.length) warnings.push('No two-sided quotes')
  return { schema: l1 ? 'l1' : 'events', observations, rowCount: eventTimestamps.length, truncated, warnings }
}

export function generateSampleCsv(kind: SampleKind, seed = LAB4_DEFAULTS.seed): string {
  const { quotes, trades } = simulateObservations({ ...LAB4_DEFAULTS, kind, seed })
  const lines = ['timestamp,bid_px,bid_sz,ask_px,ask_sz,trade_px,trade_sz,trade_sign']
  let i = 0
  for (const q of quotes) {
    const fields = [q.timestamp, q.bidPrice, q.bidQty, q.askPrice, q.askQty]
    if (trades[i]?.timestamp !== q.timestamp) lines.push(fields.join(',') + ',,,')
    while (trades[i]?.timestamp === q.timestamp) {
      const t = trades[i++]
      lines.push([...fields, t.price, t.qty, t.sign].join(','))
    }
  }
  return lines.join('\n')
}
