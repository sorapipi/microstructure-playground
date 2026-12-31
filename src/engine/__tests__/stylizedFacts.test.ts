import { describe, expect, it } from 'vitest'
import { generateSampleCsv, parseMicrostructureCsv as parse } from '../csvReplay'
import { runLab1Cascade } from '../lab1Cascade'
import { LAB1_PRESETS, LAB4_DEFAULTS } from '../presets'
import { Prng } from '../prng'
import {
  arrivalDiagnostics, diagnoseObservations, erfc, extractObservationsFromLab1,
  fitImpact, returnDiagnostics, runLab4Diagnostics, signDiagnostics,
} from '../stylizedFacts'
import type { QuoteObservation } from '../types'

const quote = (timestamp: number, bidPrice: number, bidQty = 2, askQty = 2): QuoteObservation =>
  ({ timestamp, bidPrice, bidQty, askPrice: bidPrice + 2, askQty })

describe('event time and calendar time', () => {
  it('recovers exact Kyle impact from tied events and complete right-closed bins', () => {
    const quotes = [quote(0, 10), quote(1, 11), quote(1, 12), quote(2, 11), quote(4, 12)]
    const r = diagnoseObservations({ quotes, trades: [], eventTimestamps: [] }, { returnBinSec: 1 })
    expect(r.impact).toEqual({
      slope: 0.25, intercept: 0, rSquared: 1, stdError: 0, tStat: null, sampleCount: 4,
      scatter: [{ ofi: 8, deltaP: 2 }, { ofi: -4, deltaP: -1 }, { ofi: 0, deltaP: 0 }, { ofi: 4, deltaP: 1 }],
    })
    expect(r.returns.mean).toBeCloseTo(Math.log(13 / 11) / 4, 13)
    expect(r.returns.count).toBe(4)
    const path = [quote(0, 10), quote(0.5, 10, 6, 1), quote(1, 11), quote(2, 10), quote(3, 10)]
    expect(diagnoseObservations({ quotes: path, trades: [], eventTimestamps: [] })
      .impact?.scatter[0]).toEqual({ ofi: 8, deltaP: 1 })
  })

  it('uses n-2 residual degrees of freedom and guards singular fits', () => {
    // y = 3 + 2x + [1, -2, 1], with residuals orthogonal to 1 and x.
    const points = [-1, 0, 1].map((ofi, i) => ({ ofi, deltaP: [2, 1, 6][i] }))
    const fit = fitImpact(points)!
    expect(fit).toMatchObject({ slope: 2, intercept: 3 })
    expect(fit.stdError).toBeCloseTo(Math.sqrt(3), 12)
    expect(fit.tStat).toBeCloseTo(2 / Math.sqrt(3), 12)
    expect(fit.rSquared).toBeCloseTo(4 / 7, 12)
    expect(fitImpact(points.slice(1))).toBeNull()
    expect(fitImpact(points.map(p => ({ ...p, ofi: 2 })))).toBeNull()
    expect(fitImpact(points.map(p => ({ ...p, ofi: 0.1 })))).toBeNull()
    expect(fitImpact(points.map(p => ({ ...p, deltaP: 0 })))).toMatchObject({ tStat: null, rSquared: null })
  })

  it('counts a multi-level market sweep once with the full quantity and VWAP', () => {
    const result = runLab1Cascade({ ...LAB1_PRESETS[0].config, duration: 1,
      manualShocks: [{ type: 'MARKET_SWEEP_SELL', timestamp: 0, qty: 40 }] })
    const first = result.tape[0]
    expect(first.action === 'market' && first.result.trades.length).toBeGreaterThan(1)
    const { trades } = extractObservationsFromLab1(result, 0.01)
    expect(trades.filter(t => t.timestamp === 0)).toEqual([
      { timestamp: 0, price: (30 * 10000 + 10 * 9999) / 40 * 0.01, qty: 40, sign: -1 },
    ])
  })

  it('extracts separate aggressive orders between frames even on forced ties', () => {
    const result = runLab1Cascade({ ...LAB1_PRESETS[0].config, fps: 1, duration: 1,
      manualShocks: [0.2, 0.2].map(timestamp => ({ type: 'MARKET_SWEEP_BUY', qty: 40, timestamp })) })
    const obs = extractObservationsFromLab1(result, 0.01)
    expect(obs.eventTimestamps).toEqual(result.tape.map(e => e.timestamp))
    expect(obs.quotes.filter(q => q.timestamp === 0.2)).toHaveLength(2)
    expect(obs.trades.filter(t => t.timestamp === 0.2)).toHaveLength(2)
    expect(obs.trades.filter(t => t.timestamp === 0.2).reduce((s, t) => s + t.qty * t.sign, 0)).toBe(80)
    expect(obs.quotes.at(-1)?.askPrice).toBe(result.frames[1].bestAsk! * 0.01)
    expect(() => extractObservationsFromLab1(result, 0)).toThrow(RangeError)
    for (const settings of [{ returnBinSec: 0 }, { ofiBinSec: Infinity }, { maxLag: 1.5 }, { ofiBinSec: 1e-12 }]) {
      expect(() => diagnoseObservations(obs, settings)).toThrow(RangeError)
    }
  })
})

describe('stylized facts', () => {
  it('normalizes by total centered energy, fits only positive lags and contrasts white noise', () => {
    const r = signDiagnostics([...Array(8).fill(1), ...Array(8).fill(-1)])!
    expect(r.acf.slice(0, 3).map(x => x.rho)).toEqual([13 / 16, 10 / 16, 7 / 16])
    expect(r.confidenceBand).toBe(0.49)
    expect(r.gammaSign).toBeGreaterThan(0)
    const rng = new Prng(93)
    const noise = signDiagnostics(Array.from({ length: 10000 }, () => rng.nextFloat() < 0.5 ? -1 : 1))!
    expect(noise.acf).toHaveLength(25)
    expect(noise.acf.every(p => Math.abs(p.rho) < 0.05)).toBe(true)
    expect(signDiagnostics([1, -1, 1])?.gammaSign).toBeNull()
    expect(signDiagnostics([1, 1, 1])).toBeNull()
    expect(signDiagnostics([1, -1])).toBeNull()
  })

  it('computes sample std, fourth central moment, strict CCDF and Hill order statistics', () => {
    const xs = [1, 2, 3, 4, 5, 50].flatMap(x => [x, -x]).concat(Array(88).fill(0))
    const r = returnDiagnostics(xs)
    expect(r.std).toBeCloseTo(Math.sqrt(5110 / 99), 12)
    expect(r.excessKurtosis).toBeGreaterThan(40)
    expect(r.ccdf.find(p => p.z === 4)?.empiricalCcdf).toBe(0.02)
    expect(r.ccdf.find(p => p.z === 2)?.gaussianCcdf).toBeCloseTo(0.045500264, 6)
    expect(erfc(1)).toBeCloseTo(0.157299207, 6)
    expect(erfc(-0.5)).toBeCloseTo(1.520499878, 6)
    expect(r.hillAlpha).toBeCloseTo(5 / Math.log(6000), 12)
    expect(returnDiagnostics([1, 1, 1])).toMatchObject({ std: 0, hillAlpha: null, excessKurtosis: null })
    expect(returnDiagnostics([0.1, 0.1, 0.1]).std).toBe(0)
  })

  it('returns no Hill index when the threshold falls among unchanged prices', () => {
    const sparse = Array(100).fill(0)
    sparse[3] = sparse[70] = 1
    sparse[40] = 2
    expect(returnDiagnostics(sparse).hillAlpha).toBeNull()
    expect(returnDiagnostics([-2, -1, 0, 1, 2]).excessKurtosis).toBeCloseTo(-1.3, 12)
  })

  it('matches reference Kolmogorov tails in both series and the sample dispersion', () => {
    // Equal gaps give D = 1 - 1/e. References are the alternating series summed independently.
    expect(arrivalDiagnostics([0, 1]).pValue).toBeCloseTo(0.819117453845, 10)
    expect(arrivalDiagnostics([0, 1, 2, 3, 4]).pValue).toBeCloseTo(0.081795549027, 10)
    expect(arrivalDiagnostics([0, 1, 4]).dispersionIndex).toBeCloseTo(Math.SQRT1_2, 12)
  })

  it('uses all gaps for KS and only subsamples the display', () => {
    const n = 997
    const gaps = Array.from({ length: n }, (_, i) => -Math.log1p(-(i + 0.5) / n))
    const times = [0, 0]
    for (const gap of gaps) times.push(times.at(-1)! + gap)
    const r = arrivalDiagnostics(times)
    const d = Math.max(...gaps.map((x, i) =>
      Math.abs(1 - Math.exp(-r.rate! * x) - (i + 0.5) / n) + 0.5 / n))
    expect(r.ksStatistic).toBeCloseTo(d, 11)
    expect(r.zeroGapCount).toBe(1)
    expect(r.pValue).toBeGreaterThan(0.95)
    expect(r.qq).toHaveLength(200)
    expect(r.qq.at(-1)?.theoretical).toBeCloseTo(gaps.at(-1)! / r.rate!, 11)
    expect(arrivalDiagnostics([2, 2])).toMatchObject({ zeroGapCount: 1, rate: null, pValue: null })
    expect(() => arrivalDiagnostics([2, 1])).toThrow(RangeError)
  })

  it('distinguishes seeded Poisson and clustered Hawkes arrivals', () => {
    const p = runLab4Diagnostics({ ...LAB4_DEFAULTS, kind: 'poisson_calm' })
    const h = runLab4Diagnostics(LAB4_DEFAULTS)
    expect(p.arrivals.pValue).toBeGreaterThan(0.1)
    expect(h.arrivals.pValue).toBeLessThan(0.01)
    expect(h.arrivals.dispersionIndex).toBeGreaterThan(1)
    expect(h.impact).not.toBeNull()
  })
})

describe('local CSV replay', () => {
  const header = 'timestamp,bid_px,bid_sz,ask_px,ask_sz\n'
  const events = 'time,event_type,side,px,qty\n'
  it('supports aliases, BOM, blank lines, quoted commas, escaped quotes and CRLF', () => {
    const r = parse('\uFEFF"TS",BidPrice,BidSize,AskPrice,AskSize,TradePrice,TradeSize,TradeSign,note\r\n' +
      '\r\n"0",10,5,11,6,,,,"hello, ""you"""\r\n1,10,3,11,6,10,2,S,\r\n')
    expect(r).toMatchObject({ schema: 'l1', rowCount: 2, truncated: false, warnings: [] })
    expect(r.observations.trades).toEqual([{ timestamp: 1, price: 10, qty: 2, sign: -1 }])
  })
  it('replays price-level additions, cancels and aggressive prints', () => {
    const r = parse(events + '0,add,bid,10,4\n0,LO,ask,12,5\n1,cancel,b,10,2\n2,trade,buy,12,3')
    expect(r.schema).toBe('events')
    expect(r.observations.quotes.at(-1)).toEqual(quote(2, 10))
    expect(r.observations.trades[0]).toEqual({ timestamp: 2, price: 12, qty: 3, sign: 1 })
    expect(r.observations.eventTimestamps).toEqual([0, 0, 1, 2])
  })
  it('clears levels exactly for decimal sizes and respects the print price', () => {
    const book = events + '0,add,bid,9,5\n0,add,ask,12,5\n'
    const last = (text: string) => parse(book + text).observations.quotes.at(-1)
    expect(last('0,add,bid,10,0.1\n0,add,bid,10,0.2\n1,cancel,bid,10,0.3')).toMatchObject({ bidPrice: 9, bidQty: 5 })
    expect(last('0,add,bid,10,0.3\n1,cancel,bid,10,0.1\n2,cancel,bid,10,0.2')).toMatchObject({ bidPrice: 9, bidQty: 5 })
    expect(last('0,add,ask,11,0.1\n0,add,ask,11,0.2\n1,trade,buy,11,0.3')).toMatchObject({ askPrice: 12, askQty: 5 })
    expect(last('0,add,ask,11,1\n1,trade,buy,11,3')).toMatchObject({ askPrice: 12, askQty: 5 })
    expect(() => parse(book + '1,cancel,bid,9,5.1')).toThrow(RangeError)
    expect(() => parse(book + '1,add,bid,12,1')).toThrow(RangeError)
  })
  it('rejects malformed schemas, quotes, numeric fields, timestamps, events and limits', () => {
    for (const text of ['', 'junk', header, header + '0,1,1,1,1', header + '0,1,1,2,',
      header + '0,1,0,2,1', header + '0,NaN,1,2,1', header + '0,1,1,2,1e999',
      header + '1,1,1,2,1\n0,1,1,2,1', header + '"0,1,1,2,1', header + '"0"x,1,1,2,1',
      header + '0,1,1,2', events + '0,bad,b,1,2', events + '0,lo,X,1,2', events + '0,cancel,b,1,2',
      'ts,bid,bid_qty,ask,ask_qty,trade_px\n1,1,2,3,4,2']) expect(() => parse(text)).toThrow(RangeError)
    expect(() => parse(header, { maxRows: 0 })).toThrow(RangeError)
  })
  it('limits data records before parsing the discarded suffix', () => {
    const text = header + '0,1,1,2,1\n\n'
    expect(parse(text, { maxRows: 1 }).truncated).toBe(false)
    const r = parse(text + '"invalid', { maxRows: 1 })
    expect(r.truncated).toBe(true)
    expect(r.warnings).toHaveLength(1)
    expect(parse(header + '0,1,1,2,1\n'.repeat(50001))).toMatchObject({ rowCount: 50000, truncated: true })
  })
  it.each(['hawkes_bursty', 'poisson_calm'] as const)('round trips %s deterministically', kind => {
    const csv = generateSampleCsv(kind, 173)
    expect(generateSampleCsv(kind, 173)).toBe(csv)
    const { observations } = parse(csv)
    const result = diagnoseObservations(observations)
    expect(result.signs?.count).toBeGreaterThan(10)
    expect(result.returns.count).toBe(240)
    expect(result.impact?.sampleCount).toBe(60)
    expect(result.arrivals.qq).toHaveLength(200)
  })
})
