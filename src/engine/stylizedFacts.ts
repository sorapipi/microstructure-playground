import { runLab1Cascade } from './lab1Cascade'
import { LAB1_PRESETS, LAB4_DEFAULTS } from './presets'
import type {
  DiagnosticSettings, ImpactPoint, ImpactRegression, Lab1Config, Lab1Result, Lab4Config,
  Matrix6, MicrostructureObservationStream, QuoteObservation, TapeEntry,
} from './types'

const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0)
// Shift before summing so constant decimal observations stay exactly constant.
const mean = (xs: number[]) => xs[0] + xs.reduce((s, x) => s + (x - xs[0]), 0) / xs.length
const positive = (x: number) => Number.isFinite(x) && x > 0
const finite = (x: number) => Number.isFinite(x) ? x : null

// Reconstruct level deltas between snapshots. A snapshot also reveals deeper
// initial levels after sweeps. Diagnostics request the entire initial ladder.
function updateLevels(entry: TapeEntry, bids: Map<number, number>, asks: Map<number, number>) {
  function adjust(buy: boolean, tick: number, change: number) {
    const side = buy ? bids : asks
    const qty = (side.get(tick) ?? 0) + change
    if (qty > 0) side.set(tick, qty)
    else side.delete(tick)
  }
  if (entry.action === 'cancel') {
    for (const c of entry.cancellations) if (c.canceled) adjust(c.side === 'BUY', c.priceTick, -c.canceledQty)
  } else if (entry.action !== 'noop') {
    for (const t of entry.result.trades) adjust(t.aggressorSide === 'SELL', t.priceTick, -t.qty)
    if (entry.action === 'limit') adjust(entry.order.side === 'BUY', entry.order.priceTick, entry.result.restingQty)
  }
}

export function extractObservationsFromLab1(result: Lab1Result, tickSize = 1): MicrostructureObservationStream {
  if (!positive(tickSize)) throw new RangeError('Invalid tick size')
  const { tape, frames } = result
  const trades: MicrostructureObservationStream['trades'] = []
  const quotes: QuoteObservation[] = []
  const bids = new Map<number, number>()
  const asks = new Map<number, number>()
  function snapshot(timestamp: number) {
    if (!bids.size || !asks.size) return
    const bid = Math.max(...bids.keys())
    const ask = Math.min(...asks.keys())
    quotes.push({ timestamp, bidPrice: bid * tickSize, bidQty: bids.get(bid)!,
      askPrice: ask * tickSize, askQty: asks.get(ask)! })
  }
  for (const entry of tape) {
    if (entry.action === 'market') {
      // One aggressor can consume many resting orders. Keep tied pulses distinct.
      let qty = 0, notional = 0
      for (const fill of entry.result.trades) {
        qty += fill.qty
        notional += fill.priceTick * fill.qty
      }
      if (qty) trades.push({ timestamp: entry.timestamp, price: notional / qty * tickSize,
        qty, sign: entry.order.side === 'BUY' ? 1 : -1 })
    } else if (entry.action === 'limit') {
      for (const t of entry.result.trades) {
        trades.push({ timestamp: t.timestamp, price: t.priceTick * tickSize, qty: t.qty,
          sign: t.aggressorSide === 'BUY' ? 1 : -1 })
      }
    }
  }
  // Frame zero already includes any forced jumps at zero.
  let index = frames[0].eventCount
  for (const frame of frames) {
    if (frame !== frames[0] && index === frame.eventCount) continue
    while (index < frame.eventCount) {
      const entry = tape[index++]
      updateLevels(entry, bids, asks)
      if (index < frame.eventCount) snapshot(entry.timestamp)
    }
    for (const level of frame.bids) bids.set(level.priceTick, level.qty)
    for (const level of frame.asks) asks.set(level.priceTick, level.qty)
    const t = index ? tape[index - 1].timestamp : 0
    snapshot(t)
  }
  if (quotes.length && quotes.at(-1)!.timestamp < result.endTime) snapshot(result.endTime)
  return { quotes, trades, eventTimestamps: tape.map(e => e.timestamp) }
}

export function simulateObservations(config: Lab4Config) {
  const { kind = LAB4_DEFAULTS.kind, tickSize = LAB4_DEFAULTS.tickSize, seed, duration } = config
  if (kind !== 'poisson_calm' && kind !== 'hawkes_bursty') throw new RangeError('Unknown flow model')
  const base: Lab1Config = LAB1_PRESETS[kind === 'poisson_calm' ? 3 : 0].config
  // Faster decay and proportionally stronger jumps give short clusters
  // (integrated kernel scaled by 1.5) against a quieter background.
  const flow: Lab1Config = kind === 'poisson_calm' ? base : {
    ...base, mu: [1.5, 1.5, 0.6, 0.6, 0.6, 0.6],
    alpha: base.alpha.map(row => row.map(x => x * 6)) as Matrix6,
    beta: base.beta.map(row => row.map(x => x * 4)) as Matrix6,
  }
  const result = runLab1Cascade({ ...flow, seed, duration, fps: 1, depthLevels: 30 })
  return extractObservationsFromLab1(result, tickSize)
}

export function fitImpact(scatter: ImpactPoint[]): ImpactRegression | null {
  const n = scatter.length
  if (n < 3 || scatter.every(p => p.ofi === scatter[0].ofi)) return null
  const x = mean(scatter.map(p => p.ofi))
  const y = mean(scatter.map(p => p.deltaP))
  let xx = 0, xy = 0, yy = 0
  for (const { ofi, deltaP } of scatter) {
    xx += (ofi - x) ** 2
    xy += (ofi - x) * (deltaP - y)
    yy += (deltaP - y) ** 2
  }
  if (!positive(xx)) return null
  const slope = xy / xx
  const intercept = y - slope * x
  const rss = sum(scatter.map(p => (p.deltaP - intercept - slope * p.ofi) ** 2))
  const stdError = Math.sqrt(rss / (n - 2) / xx)
  if (![slope, intercept, stdError, yy].every(Number.isFinite)) return null
  return { sampleCount: n, slope, intercept, stdError, scatter,
    tStat: stdError > 0 ? finite(slope / stdError) : null,
    rSquared: yy > 0 ? Math.max(0, Math.min(1, 1 - rss / yy)) : null }
}

export function signDiagnostics(signs: number[], maxLag = 25) {
  if (!Number.isSafeInteger(maxLag) || maxLag < 1) throw new RangeError('Invalid maxLag')
  const n = signs.length
  if (n < 3) return null
  const center = mean(signs)
  const d = signs.map(s => s - center)
  const denom = sum(d.map(x => x * x))
  if (!positive(denom)) return null
  const acf = []
  const logPairs: ImpactPoint[] = []
  for (let lag = 1; lag <= Math.min(n - 1, maxLag); lag++) {
    let numerator = 0
    for (let i = lag; i < n; i++) numerator += d[i] * d[i - lag]
    const rho = numerator / denom
    acf.push({ lag, rho })
    if (rho > 0) logPairs.push({ ofi: Math.log(lag), deltaP: Math.log(rho) })
  }
  const fit = fitImpact(logPairs)
  return { count: n, acf, confidenceBand: 1.96 / Math.sqrt(n), gammaSign: fit ? -fit.slope : null }
}

// Abramowitz & Stegun 7.1.26. Evaluate the complement directly in the tail.
export function erfc(x: number): number {
  if (x < 0) return 2 - erfc(-x)
  if (x === 0) return 1
  const t = 1 / (1 + 0.3275911 * x)
  return t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 +
    t * (-1.453152027 + t * 1.061405429)))) * Math.exp(-x * x)
}

export function returnDiagnostics(returns: number[]) {
  const count = returns.length
  const avg = count ? mean(returns) : null
  const d = returns.map(r => r - avg!)
  const ss = sum(d.map(x => x * x))
  const std = count > 1 ? Math.sqrt(ss / (count - 1)) : null
  const ccdf: { z: number; empiricalCcdf: number; gaussianCcdf: number }[] = []
  let excessKurtosis = null, hillAlpha = null
  if (std && ss > 0) {
    excessKurtosis = finite(sum(d.map(x => x ** 4)) * count / (ss * ss) - 3)
    const sorted = d.map(x => Math.abs(x / std)).sort((a, b) => b - a)
    const k = Math.max(5, Math.floor(count / 10))
    // Centering turns unchanged prices into tiny positive |z|. They are not tail data.
    if (sorted[k] > 0 && returns.filter(r => r !== 0).length > k) {
      const logSum = sum(sorted.slice(0, k).map(x => Math.log(x / sorted[k])))
      if (logSum > 0) hillAlpha = finite(k / logSum)
    }
    let above = count
    for (let z = 0; z <= 8; z += 0.25) {
      while (above && sorted[above - 1] <= z) above--
      ccdf.push({ z, empiricalCcdf: above / count, gaussianCcdf: erfc(z / Math.SQRT2) })
    }
  }
  return { count, mean: avg, std, excessKurtosis, hillAlpha, ccdf }
}

// Survival function of the asymptotic Kolmogorov distribution. Switch
// series for small statistics to avoid cancellation near probability one.
function kolmogorov(x: number) {
  if (x === 0) return 1
  let total = 0
  for (let i = 1; i <= 100; i++) {
    const term = x < 0.82
      ? Math.exp(-0.125 * ((2 * i - 1) * Math.PI / x) ** 2)
      : Math.exp(-2 * (i * x) ** 2) * (i % 2 ? 1 : -1)
    total += term
    if (Math.abs(term) < 1e-16) break
  }
  return Math.min(1, Math.max(0, x < 0.82 ? 1 - Math.sqrt(2 * Math.PI) * total / x : 2 * total))
}

export function arrivalDiagnostics(times: number[]) {
  const gaps = []
  let zeroGapCount = 0
  for (let i = 0; i < times.length; i++) {
    if (!Number.isFinite(times[i])) throw new RangeError('Invalid timestamp')
    if (!i) continue
    const gap = times[i] - times[i - 1]
    if (gap === 0) zeroGapCount++
    else if (positive(gap)) gaps.push(gap)
    else throw new RangeError('Invalid timestamp order or gap')
  }
  gaps.sort((a, b) => a - b)
  const count = gaps.length
  const qq: { theoretical: number; empirical: number }[] = []
  const base = { count, zeroGapCount, qq }
  if (!count) return { ...base, rate: null, dispersionIndex: null, ksStatistic: null, pValue: null }
  const avg = sum(gaps) / count
  const rate = 1 / avg
  if (!positive(rate)) throw new RangeError('Unrepresentable event rate')
  const dispersionIndex = count < 2 ? null :
    Math.sqrt(sum(gaps.map(t => (t / avg - 1) ** 2)) / (count - 1))
  let ksStatistic = 0
  for (let i = 0; i < count; i++) {
    const cdf = -Math.expm1(-rate * gaps[i])
    ksStatistic = Math.max(ksStatistic, (i + 1) / count - cdf, cdf - i / count)
  }
  const points = Math.min(200, count)
  for (let j = 0; j < points; j++) {
    const i = Math.round(j * (count - 1) / Math.max(1, points - 1))
    qq.push({ theoretical: -Math.log1p(-(i + 0.5) / count) / rate, empirical: gaps[i] })
  }
  return { ...base, rate, dispersionIndex, ksStatistic, pValue: kolmogorov(Math.sqrt(count) * ksStatistic) }
}

const mid = (q: QuoteObservation) => q.bidPrice / 2 + q.askPrice / 2

// CKS indicators overlap at equality. CSV prices need not be integer ticks.
function imbalance(a: QuoteObservation, b: QuoteObservation) {
  return (b.bidPrice >= a.bidPrice ? b.bidQty : 0) - (b.bidPrice <= a.bidPrice ? a.bidQty : 0)
    - (b.askPrice <= a.askPrice ? b.askQty : 0) + (b.askPrice >= a.askPrice ? a.askQty : 0)
}

// Complete intervals (t, t + width], anchored at the first observable mid.
// Ties enter in tape order, including the last update on a grid boundary.
function bins(quotes: QuoteObservation[], width: number, visit: (before: number, after: number, ofi: number) => void) {
  if (!positive(width)) throw new RangeError('Expected positive finite bin width')
  if (!quotes.length) return
  const start = quotes[0].timestamp
  const span = quotes.at(-1)!.timestamp - start
  if (span / width > 1_000_000) throw new RangeError('Too many time bins')
  let i = 0
  while (quotes[i + 1]?.timestamp === start) i++
  for (let m = 1; m <= Math.floor(span / width + 1e-9); m++) {
    const before = mid(quotes[i])
    let ofi = 0
    const edge = start + m * width
    const tolerance = Number.EPSILON * Math.abs(edge)
    while (i + 1 < quotes.length && quotes[i + 1].timestamp - edge <= tolerance) {
      ofi += imbalance(quotes[i], quotes[i + 1])
      i++
    }
    visit(before, mid(quotes[i]), ofi)
  }
}

export function diagnoseObservations(stream: MicrostructureObservationStream, settings: DiagnosticSettings = {}) {
  const { maxLag, returnBinSec = LAB4_DEFAULTS.returnBinSec, ofiBinSec = LAB4_DEFAULTS.ofiBinSec } = settings
  const { quotes, trades, eventTimestamps } = stream
  let previous = -Infinity
  for (const q of quotes) {
    if (!Number.isFinite(q.timestamp) || q.timestamp < previous || q.bidPrice >= q.askPrice ||
      ![q.bidPrice, q.bidQty, q.askPrice, q.askQty].every(positive)) throw new RangeError('Invalid L1 quote')
    previous = q.timestamp
  }
  const returns: number[] = []
  const scatter: ImpactPoint[] = []
  bins(quotes, returnBinSec, (a, b) => {
    const ratio = b / a
    returns.push(positive(ratio) ? Math.log(ratio) : Math.log(b) - Math.log(a))
  })
  bins(quotes, ofiBinSec, (a, b, ofi) => scatter.push({ ofi, deltaP: b - a }))
  return { signs: signDiagnostics(trades.map(t => t.sign), maxLag), returns: returnDiagnostics(returns),
    impact: fitImpact(scatter), arrivals: arrivalDiagnostics(eventTimestamps) }
}

export function runLab4Diagnostics(config: Lab4Config) {
  const observations = config.observations ?? simulateObservations(config)
  return { observations, ...diagnoseObservations(observations, config) }
}
