import { describe, expect, it } from 'vitest'
import {
  computeAlmgrenChrissSchedule as schedule, computeEfficientFrontier, runLab3OptimalExecution as run,
} from '../optimalExecution'
import { LAB3_DEFAULTS, LAB3_PRESETS } from '../presets'
import { Prng } from '../prng'
import { EXECUTION_STRATEGIES } from '../types'
import type { Lab3Config } from '../types'

const base = { ...LAB3_DEFAULTS, targetQty: 1003, slices: 17, duration: 34, baseMarketVolumePerSlice: 250 }
const sum = (values: number[]) => values.reduce((s, x) => s + x, 0)
const squares = (values: number[]) => sum(values.map(x => x * x))
function close(actual: number, expected: number) {
  expect(Math.abs(actual - expected)).toBeLessThan(1e-9)
}

describe('discrete Almgren-Chriss solution', () => {
  it('matches the hyperbolic trajectory and continuous moments independently of integer rounding', () => {
    const c = { ...base, riskAversion: 0.00003, sigma: 1.7 }
    const a = schedule(c)
    const tau = c.duration / c.slices
    const eta = c.etaTemp - 0.5 * c.gammaPerm * tau
    const kappa = Math.acosh(1 + c.riskAversion * c.sigma ** 2 * tau ** 2 / (2 * eta)) / tau
    expect(a.etaTilde).toBe(eta)
    const x = Array.from({ length: c.slices + 1 }, (_, i) =>
      c.targetQty * Math.sinh(kappa * (c.duration - i * tau)) / Math.sinh(kappa * c.duration))
    const trades = x.slice(1).map((v, i) => x[i] - v)
    x.forEach((v, i) => close(a.holdingsExact[i], v))
    trades.forEach((v, i) => close(a.tradesExact[i], v))
    close(a.expectedISTicks, 0.5 * c.gammaPerm * c.targetQty ** 2 +
      c.halfSpread * c.targetQty + eta / tau * squares(trades))
    expect(a.varianceISTicks / (c.sigma ** 2 * tau * squares(x.slice(1, -1)))).toBeCloseTo(1, 13)
    expect(a.trades).not.toEqual(a.tradesExact)
  })

  it('uses exact TWAP at zero and approaches it smoothly from positive risk aversion', () => {
    const twap = run(base).strategies.TWAP
    const x = Array.from({ length: 18 }, (_, i) => 1003 * (1 - i / 17))
    const zero = schedule({ ...base, riskAversion: 0 })
    expect(zero.holdingsExact).toEqual(x)
    expect(zero.trades).toEqual(twap.trades)
    const small = schedule({ ...base, riskAversion: 1e-15 })
    expect(small.trades).toEqual(twap.trades)
    expect(small.holdingsExact[8]).toBeLessThan(x[8])
    small.holdingsExact.forEach((v, i) => expect(Math.abs(v - x[i])).toBeLessThan(3e-8))
  })

  it('resolves accumulated curvature even with a per-slice ratio of 5e-13', () => {
    const a = schedule({
      ...base, targetQty: 1e6, slices: 100000, duration: 100000, riskAversion: 1e-12,
      gammaPerm: 0, etaTemp: 1, sigma: 1,
    })
    // sinh(z)/sinh(2z) = 1/(2 cosh(z)). Here z = 0.05 to within 3e-15.
    expect(Math.abs(a.holdingsExact[50000] - 5e5 / Math.cosh(0.05))).toBeLessThan(1e-8)
    expect(sum(a.trades)).toBe(1e6)
  })

  it('avoids sinh overflow for long grids and extreme finite lambda', () => {
    for (const riskAversion of [1e6, Number.MAX_VALUE]) {
      const a = schedule({ ...base, duration: 512, slices: 256, riskAversion })
      expect(a.trades[0]).toBe(base.targetQty)
      expect(a.trades.slice(1).every(x => x === 0)).toBe(true)
      expect([...a.holdingsExact, ...a.tradesExact, a.expectedISTicks, a.varianceISTicks]
        .every(x => Number.isFinite(x) && x >= 0)).toBe(true)
      expect(a.holdingsExact[0]).toBe(1003)
      expect(a.holdingsExact.at(-1)).toBe(0)
    }
  })

  it('rejects nonconvex costs, noninteger counts, invalid model and simulation parameters', () => {
    for (const bad of [
      { gammaPerm: 0.004 }, { gammaPerm: 0.005 }, { gammaPerm: -1 }, { etaTemp: 0 },
      { targetQty: 0 }, { targetQty: 5.1 }, { targetQty: 2 ** 53 }, { duration: NaN }, { sigma: 0 },
      { slices: 1.5 }, { slices: 0 }, { riskAversion: -1 }, { riskAversion: Infinity }, { halfSpread: -1 },
    ]) expect(() => schedule({ ...base, ...bad })).toThrow(RangeError)
    for (const bad of [
      { povRate: 0 }, { povRate: 1 }, { povRate: NaN }, { baseMarketVolumePerSlice: 0 },
      { baseMarketVolumePerSlice: 1.25 },
      { mcPaths: 0 }, { mcPaths: 1.5 }, { side: 'buy' }, { seed: 2.2 }, { initialMidTick: 0 },
      { tickSize: Infinity }, { transientImpact: -1 }, { resilienceRate: -1 },
    ]) {
      const config = { ...base, ...bad } as Lab3Config
      expect(() => run(config)).toThrow(RangeError)
      expect(() => computeEfficientFrontier(config)).toThrow(RangeError)
    }
  })
})

describe('common-path execution', () => {
  it.each(['SELL', 'BUY'] as const)('conserves all shares including forced POV cleanup for %s', side => {
    for (const targetQty of [1003, 7]) {
      const c = { ...base, targetQty, side }
      const { strategies, marketVolumes, schedule: ac } = run(c)
      for (const name of EXECUTION_STRATEGIES) {
        const { trades, holdings, slices } = strategies[name]
        expect(trades).toHaveLength(17)
        expect(holdings).toHaveLength(18)
        expect(holdings[0]).toBe(targetQty)
        expect(holdings.at(-1)).toBe(0)
        expect(sum(trades)).toBe(targetQty)
        expect(trades.every(x => Number.isSafeInteger(x) && x >= 0)).toBe(true)
        trades.forEach((qty, i) => {
          expect(holdings[i] - qty).toBe(holdings[i + 1])
          expect(slices[i].remaining).toBe(holdings[i + 1])
          expect(slices[i].qty).toBe(qty)
          if (name === 'POV') {
            const take = Math.round(c.povRate / (1 - c.povRate) * marketVolumes[i])
            expect(qty).toBe(i === 16 ? holdings[i] : Math.min(take, holdings[i]))
          }
        })
      }
      const twap = strategies.TWAP.trades
      expect(Math.max(...twap) - Math.min(...twap)).toBeLessThanOrEqual(1)
      expect(strategies.IMMEDIATE_SWEEP.trades[0]).toBe(targetQty)
      expect(strategies.ALMGREN_CHRISS.trades).toEqual(ac.trades)
      if (targetQty === 1003) expect(strategies.POV.trades[16]).toBeGreaterThan(200)
    }
  })

  it.each(['SELL', 'BUY'] as const)('rebuilds %s slice prices, impact states and signed shortfall', side => {
    const c = { ...base, side, initialMidTick: 500, tickSize: 0.05, transientImpact: 0.003 }
    const d = side === 'BUY' ? 1 : -1
    const r = run(c)
    const tau = c.duration / c.slices
    for (const name of EXECUTION_STRATEGIES) {
      const s = r.strategies[name]
      let fundamental = c.initialMidTick
      let transient = 0
      let executed = 0
      let carry = 0
      let realized = 0
      let timing = 0
      for (const [i, step] of s.slices.entries()) {
        const qty = s.trades[i]
        transient *= Math.exp(-c.resilienceRate * tau)
        close(step.transientBefore, transient)
        carry += qty * transient
        // Previous permanent displacement + full eta is equivalent to the
        // midpoint permanent convention with eta tilde.
        if (qty) {
          const price = fundamental + d * (c.gammaPerm * executed + c.halfSpread + c.etaTemp * qty / tau + transient)
          close(step.executionPrice!, price)
          realized += d * qty * (step.executionPrice! - c.initialMidTick)
        } else expect(step.executionPrice).toBeNull()
        executed += qty
        fundamental += r.priceIncrements[i]
        timing += d * (c.targetQty - executed) * r.priceIncrements[i]
        transient += c.transientImpact * qty
        close(step.fundamental, fundamental)
        close(step.permanentMid, fundamental + d * c.gammaPerm * executed)
        close(step.transientAfter, transient)
      }
      close(s.permanentCost, 0.5 * c.gammaPerm * c.targetQty ** 2)
      close(s.transientCost, carry)
      close(s.temporaryAndSpreadCost, c.halfSpread * c.targetQty +
        (c.etaTemp / tau - c.gammaPerm / 2) * squares(s.trades) + carry)
      close(s.timingNoiseCost, timing)
      close(s.totalIS, realized)
      close(s.totalIS, s.permanentCost + s.temporaryAndSpreadCost + s.timingNoiseCost)
      close(s.isBps, 1e4 * s.totalIS / (c.targetQty * c.initialMidTick))
      close(s.isCurrency, s.totalIS * c.tickSize)
    }
  })

  it('keeps signs symmetric on the same draws, and leaves earlier paths intact when extending MC', () => {
    const sell = run({ ...base, mcPaths: 1 })
    const buy = run({ ...base, side: 'BUY' })
    expect(buy.priceIncrements).toEqual(sell.priceIncrements)
    expect(buy.marketVolumes).toEqual(sell.marketVolumes)
    for (const name of EXECUTION_STRATEGIES) {
      const a = sell.strategies[name]
      const b = buy.strategies[name]
      expect(a.trades).toEqual(b.trades)
      close(a.timingNoiseCost, -b.timingNoiseCost)
      close(a.distribution.meanBps, a.isBps)
      expect(a.distribution.stdBps).toBe(0)
    }
  })

  it('converges to bounded TWAP carry cost under time-grid refinement', () => {
    expect(LAB3_PRESETS.map(p => p.config.transientImpact)).toEqual([0.0005, 0.003, 0.0005])
    const c = LAB3_DEFAULTS
    const cost = (slices: number) => run({ ...c, slices, mcPaths: 1 }).strategies.TWAP.transientCost
    const coarse = cost(480)
    const fine = cost(1920)
    // Integrate exp(-rho * (t-u)) over 0 < u < t < T at constant rate Q/T.
    const x = c.resilienceRate * c.duration
    const limit = c.transientImpact * c.targetQty ** 2 * (x - 1 + Math.exp(-x)) / x ** 2
    expect(coarse).toBeGreaterThan(0)
    expect(fine).toBeGreaterThan(coarse)
    expect(fine).toBeLessThan(limit)
    expect(Math.abs(fine - coarse) / fine).toBeLessThan(0.05)
    expect(Math.abs(fine - limit) / limit).toBeLessThan(0.02)
  })

  it('reduces carry cost with faster recovery only on multi-period plans', () => {
    const slow = run({ ...base, resilienceRate: 0 }).strategies
    const fast = run({ ...base, resilienceRate: 2 }).strategies
    for (const name of EXECUTION_STRATEGIES) {
      const a = slow[name]
      const b = fast[name]
      if (name === 'IMMEDIATE_SWEEP') {
        expect(a.transientCost).toBe(0)
        expect(a.totalIS).toBe(b.totalIS)
        expect(a.slices[1].transientBefore).toBeGreaterThan(b.slices[1].transientBefore)
      } else {
        expect(a.transientCost).toBeGreaterThan(b.transientCost)
        expect(b.transientCost).toBeGreaterThan(0)
        close(a.totalIS - b.totalIS, a.transientCost - b.transientCost)
      }
    }
  })

  it('executes a single slice at arrival with zero timing variance and no residual exposure', () => {
    const r = run({ ...base, slices: 1, duration: 1 })
    for (const s of Object.values(r.strategies)) {
      expect(s.trades).toEqual([1003])
      expect(s.distribution.stdBps).toBe(0)
      close(s.totalIS, r.schedule.expectedISTicks)
      expect(s.timingNoiseCost).toBe(0)
    }
    expect(r.schedule.varianceISTicks).toBe(0)
  })
})

describe('frontier and empirical distribution', () => {
  it('rebuilds the POV distribution with fresh market volumes on every path', () => {
    const c = { ...base, mcPaths: 500, povRate: 0.18 }
    const rng = new Prng(c.seed)
    const tau = c.duration / c.slices
    const samples: number[] = []
    const firstTrades = new Set<number>()
    for (let path = 0; path < c.mcPaths; path++) {
      let mid = c.initialMidTick
      let sold = 0
      let carry = 0
      let shortfall = 0
      for (let i = 0; i < c.slices; i++) {
        const noise = rng.nextNormal() * c.sigma * Math.sqrt(tau)
        const volume = Math.round((rng.nextFloat() + 0.5) * c.baseMarketVolumePerSlice)
        const wanted = Math.round(volume * c.povRate / (1 - c.povRate))
        const qty = Math.min(c.targetQty - sold, i + 1 === c.slices ? c.targetQty : wanted)
        if (i === 0) firstTrades.add(qty)
        // SELL at the previous fundamental less prior permanent displacement and full eta.
        const price = mid - c.gammaPerm * sold - c.halfSpread - c.etaTemp * qty / tau - carry
        shortfall += qty * (c.initialMidTick - price)
        sold += qty
        carry = (carry + c.transientImpact * qty) * Math.exp(-c.resilienceRate * tau)
        mid += noise
      }
      samples.push(1e4 * shortfall / (c.initialMidTick * c.targetQty))
    }
    expect(firstTrades.size).toBeGreaterThan(1)
    const d = run(c).strategies.POV.distribution
    const mean = sum(samples) / samples.length
    close(d.meanBps, mean)
    close(d.stdBps, Math.sqrt(squares(samples) / samples.length - mean ** 2))
    samples.sort((a, b) => a - b)
    close(d.p50Bps, (samples[249] + samples[250]) / 2)
    close(d.p95Bps, 0.95 * samples[474] + 0.05 * samples[475])
  })

  it.each(LAB3_PRESETS)('is deterministic with monotone analytic costs and risks in $name', ({ config }) => {
    const r = run(config)
    expect(JSON.stringify(run(config))).toBe(JSON.stringify(r))
    const { points, markers } = r.frontier
    expect(computeEfficientFrontier(config)).toEqual(r.frontier)
    expect(points).toHaveLength(25)
    expect(points[0].riskAversion).toBe(0)
    for (let i = 1; i < points.length; i++) {
      expect(points[i].riskAversion).toBeGreaterThan(points[i - 1].riskAversion)
      expect(points[i].expectedISTicks).toBeGreaterThanOrEqual(points[i - 1].expectedISTicks)
      expect(points[i].stdISTicks).toBeLessThanOrEqual(points[i - 1].stdISTicks)
      const a = schedule({ ...config, riskAversion: points[i].riskAversion })
      expect(points[i].expectedISTicks).toBe(a.expectedISTicks)
      expect(points[i].stdISTicks).toBe(Math.sqrt(a.varianceISTicks))
    }
    expect(points.at(-1)!.stdISTicks).toBeLessThan(points[0].stdISTicks * 0.01)
    expect(points.at(-1)!.expectedISTicks).toBeGreaterThan(points[0].expectedISTicks)
    for (const name of EXECUTION_STRATEGIES) {
      const s = r.strategies[name]
      close(markers[name].expectedISTicks, s.totalIS - s.timingNoiseCost - s.transientCost)
      const d = s.distribution
      expect(sum(d.histogram.map(b => b.count))).toBe(120)
      expect(d.p50Bps).toBeLessThanOrEqual(d.p95Bps)
      expect(d.p95Bps).toBeLessThanOrEqual(d.histogram.at(-1)!.upperBps)
      expect(d.p50Bps).toBeGreaterThanOrEqual(d.histogram[0].lowerBps)
      if (name !== 'IMMEDIATE_SWEEP') expect(d.p95Bps).toBeGreaterThan(d.p50Bps)
    }
  })

  it('converges to continuous A-C moments and the exact integer benchmark without transient impact', () => {
    const c = { ...LAB3_DEFAULTS, transientImpact: 0, mcPaths: 16000 }
    const r = run(c)
    const bps = 1e4 / (c.initialMidTick * c.targetQty)
    const a = r.schedule
    for (const name of EXECUTION_STRATEGIES) {
      const s = r.strategies[name]
      const d = s.distribution
      const expected = 0.5 * c.gammaPerm * c.targetQty ** 2 + c.halfSpread * c.targetQty +
        (c.etaTemp / a.tau - c.gammaPerm / 2) * squares(s.trades)
      const std = c.sigma * Math.sqrt(a.tau * squares(s.holdings.slice(1, -1)))
      close(s.totalIS - s.timingNoiseCost, expected)
      close(r.frontier.markers[name].stdISBps, std * bps)
      expect(s.transientCost).toBe(0)
      if (name === 'IMMEDIATE_SWEEP') {
        close(d.meanBps, expected * bps)
        expect(d.stdBps).toBe(0)
      } else if (name !== 'POV') {
        // POV is path-dependent. These two fixed plans have Gaussian IS.
        expect(Math.abs(d.meanBps - expected * bps)).toBeLessThan(4 * std * bps / Math.sqrt(c.mcPaths))
        expect(Math.abs(d.stdBps / (std * bps) - 1)).toBeLessThan(0.025)
        expect(Math.abs(d.p50Bps - expected * bps)).toBeLessThan(0.04 * std * bps)
        expect((d.p95Bps - expected * bps) / (std * bps)).toBeCloseTo(1.645, 1)
      }
    }
    const d = r.strategies.ALMGREN_CHRISS.distribution
    const std = Math.sqrt(a.varianceISTicks) * bps
    expect(Math.abs(d.meanBps - a.expectedISTicks * bps)).toBeLessThan(4 * std / Math.sqrt(c.mcPaths))
    expect(Math.abs(d.stdBps / std - 1)).toBeLessThan(0.025)
  })
})
