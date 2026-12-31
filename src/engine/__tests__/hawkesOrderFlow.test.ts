import { describe, expect, it } from 'vitest'
import { HawkesState, simulateHawkesOrderFlow, spectralRadius } from '../hawkesOrderFlow'
import { runLab1Cascade } from '../lab1Cascade'
import { LAB1_PRESETS } from '../presets'
import type { HawkesParams, ManualShock, Matrix6, Vector6 } from '../types'

const balanced = LAB1_PRESETS[0].config
const poisson = LAB1_PRESETS[3].config
const quiet: Vector6 = [1e-9, 1e-9, 1e-9, 1e-9, 1e-9, 1e-9]

function matrix(entry: (i: number, j: number) => number): Matrix6 {
  return Array.from({ length: 6 }, (_, i) =>
    Array.from({ length: 6 }, (_, j) => entry(i, j))) as Matrix6
}

describe('Perron root', () => {
  it('resolves diagonal, symmetric, rank-one and periodic cases', () => {
    expect(spectralRadius(matrix((i, j) => i === j ? i * 0.25 : 0))).toBe(1.25)
    expect(spectralRadius(matrix((i, j) => i === j ? 0.2 : 0.1))).toBeCloseTo(0.7, 14)
    const u = [1, 2, 3, 4, 5, 6]
    const v = [0.01, 0.02, 0.03, 0.05, 0.01, 0.04]
    const dot = u.reduce((s, x, i) => s + x * v[i], 0)
    expect(spectralRadius(matrix((i, j) => u[i] * v[j]))).toBeCloseTo(dot, 14)
    expect(spectralRadius(matrix((i, j) => (i + 1) % 6 === j ? 2 ** i : 0))).toBeCloseTo(2 ** 2.5, 13)
  })

  it('ignores arbitrarily strong feed-forward coupling across reducible blocks', () => {
    const g = matrix((i, j) => i < j ? 1e6 : 0)
    expect(spectralRadius(g)).toBe(0)
    g[0][0] = 0.3
    g[1][1] = 0.3
    g[2][3] = 0.25
    g[3][2] = 1
    g[4][5] = 1.5
    g[5][4] = 0.5
    expect(spectralRadius(g)).toBeCloseTo(Math.sqrt(0.75), 14)
    expect(spectralRadius(matrix((i, j) => g[j][i]))).toBeCloseTo(Math.sqrt(0.75), 14)
  })

  it('distinguishes defective critical and immediately subcritical matrices', () => {
    for (const x of [1, 1 - Number.EPSILON / 2]) {
      const alpha = matrix((i, j) => i === j ? x : i + 1 === j ? 100 : 0)
      const result = simulateHawkesOrderFlow({ ...balanced, duration: 0, alpha, beta: matrix(() => 1) })
      expect(result.rho).toBe(x)
      expect(result.isStationary).toBe(x < 1)
    }
  })
})

// Independent Gauss-Jordan solution of (I - alpha / beta) lambda = mu.
function stationaryMean({ mu, alpha, beta }: HawkesParams) {
  const a = alpha.map((row, i) => [
    ...row.map((x, j) => Number(i === j) - x / beta[i][j]), mu[i],
  ])
  for (let i = 0; i < 6; i++) {
    const pivot = a[i][i]
    a[i] = a[i].map(x => x / pivot)
    for (let j = 0; j < 6; j++) {
      if (i === j) continue
      const factor = a[j][i]
      a[j] = a[j].map((x, k) => x - factor * a[i][k])
    }
  }
  return a.map(row => row[6])
}

describe('Ogata thinning and exponential kernels', () => {
  it('generates endogenous sell orders from a forced bid cancellation across 20 seeds', () => {
    const alpha = matrix(() => 0)
    alpha[5][2] = 50
    let sells = 0
    for (let seed = 0; seed < 20; seed++) {
      const flow = simulateHawkesOrderFlow({
        seed, duration: 5, mu: quiet, alpha, beta: matrix(() => 1),
        manualShocks: [{ timestamp: 1, type: 'CANCEL_STORM_BID', count: 1 }],
      })
      expect(flow.truncated).toBe(false)
      sells += flow.events.filter(e => !e.shock && e.timestamp > 1 && e.type === 'MO_SELL').length
    }
    // Integrated 2 -> 5 kernel over (1, 5]. Channel 5 has no offspring.
    const mean = 20 * 50 * (1 - Math.exp(-4))
    expect(Math.abs(sells - mean)).toBeLessThan(4 * Math.sqrt(mean))
  })

  it('matches independent Poisson counts within four standard deviations over 16 seeds', () => {
    const duration = 500
    const counts = [0, 0, 0, 0, 0, 0]
    for (let seed = 0; seed < 16; seed++) {
      const result = simulateHawkesOrderFlow({ ...poisson, seed, duration, maxEvents: 20000 })
      expect(result.truncated).toBe(false)
      expect(result.rho).toBe(0)
      for (const e of result.events) counts[e.channel]++
    }
    counts.forEach((count, i) => {
      const mean = poisson.mu[i] * duration * 16
      expect(Math.abs(count - mean) / Math.sqrt(mean)).toBeLessThan(4)
    })
    for (const { intensity } of runLab1Cascade({ ...poisson, duration: 2 }).frames) {
      expect(intensity.totalIntensity).toEqual(poisson.mu)
      expect(intensity.selfExcitation).toEqual([0, 0, 0, 0, 0, 0])
      expect(intensity.crossExcitation).toEqual([0, 0, 0, 0, 0, 0])
    }
  })

  it('converges within 3% of the 6D stationary mean with heterogeneous decay rates', () => {
    const config = {
      ...balanced, beta: matrix((i, j) => 4 + (2 * i + j) % 5),
      duration: 1020, maxEvents: 60000,
    }
    const theory = stationaryMean(config)
    const counts = [0, 0, 0, 0, 0, 0]
    for (let seed = 20; seed < 30; seed++) {
      const result = simulateHawkesOrderFlow({ ...config, seed })
      expect(result.isStationary).toBe(true)
      expect(result.truncated).toBe(false)
      for (const e of result.events) if (e.timestamp >= 20) counts[e.channel]++
    }
    counts.forEach((count, i) => {
      expect(Math.abs(count / 10000 / theory[i] - 1)).toBeLessThan(0.03)
    })
  })

  it('applies exact source-column jumps and distinct exponential decays without mutating reads', () => {
    const beta = matrix((i, j) => 1 + i + j)
    const state = new HawkesState({ ...balanced, beta })
    state.jump(1, 2)
    state.at(100)
    state.jump(1.25, 5)
    const sample = state.at(1.5)
    for (let i = 0; i < 6; i++) {
      const a = balanced.alpha[i][2] * Math.exp(-beta[i][2] * 0.5)
      const b = balanced.alpha[i][5] * Math.exp(-beta[i][5] * 0.25)
      expect(sample.selfExcitation[i]).toBeCloseTo(i === 2 ? a : i === 5 ? b : 0, 14)
      expect(sample.crossExcitation[i]).toBeCloseTo((i !== 2 ? a : 0) + (i !== 5 ? b : 0), 14)
    }
  })

  it('decomposes every channel and stack at every 60 Hz sample', () => {
    const { frames } = runLab1Cascade(LAB1_PRESETS[1].config)
    expect(frames).toHaveLength(1201)
    let maxError = 0
    for (const { intensity } of frames) {
      const { background, selfExcitation, crossExcitation, totalIntensity, totals } = intensity
      for (let i = 0; i < 6; i++) {
        const delta = background[i] + selfExcitation[i] + crossExcitation[i] - totalIntensity[i]
        maxError = Math.max(maxError, Math.abs(delta))
      }
      maxError = Math.max(maxError, Math.abs(
        totals.background + totals.selfExcitation + totals.crossExcitation - totals.totalIntensity,
      ))
    }
    expect(maxError).toBeLessThan(1e-12)
  })

  it('bounds explosive paths and stops playback at the last accepted event', () => {
    const result = runLab1Cascade({
      ...balanced, alpha: matrix(() => 5), beta: matrix(() => 1), maxEvents: 250, duration: 100,
    })
    expect(result.rho).toBe(30)
    expect(result.isStationary).toBe(false)
    expect(result.truncated).toBe(true)
    expect(result.tape).toHaveLength(250)
    expect(result.endTime).toBe(result.tape[249].timestamp)
    expect(result.frames.at(-1)?.timestamp).toBe(result.endTime)
    expect(result.endTime).toBeLessThan(1)
  })

  it('retains the full horizon at exactly N events and only the prefix at N - 1', () => {
    const config = { ...balanced, duration: 4 }
    const full = simulateHawkesOrderFlow(config)
    const n = full.events.length
    expect(n).toBeGreaterThan(1)
    expect(full.truncated).toBe(false)
    expect(full.events[n - 1].timestamp).toBeLessThan(config.duration)
    expect(simulateHawkesOrderFlow({ ...config, maxEvents: n })).toEqual(full)
    const shorter = simulateHawkesOrderFlow({ ...config, maxEvents: n - 1 })
    expect(shorter.truncated).toBe(true)
    expect(shorter.events).toEqual(full.events.slice(0, -1))
    expect(shorter.endTime).toBe(full.events[n - 2].timestamp)
    for (const [maxEvents, end] of [[n, config.duration], [n - 1, shorter.endTime]]) {
      const run = runLab1Cascade({ ...config, maxEvents })
      expect(run.frames.at(-1)).toMatchObject({ timestamp: end, eventCount: maxEvents })
    }
  })

  it('ignores rejected proposals after the cap but counts omitted shocks through the endpoint', () => {
    const first: ManualShock = { type: 'CANCEL_STORM_BID', timestamp: 0, count: 1 }
    const config = {
      ...poisson, seed: 0, duration: 1, mu: quiet, maxEvents: 1, beta: matrix(() => 100),
      alpha: matrix((i, j) => i === 5 && j === 2 ? 1 : 0),
    }
    // Seed 0 proposes at ~0.162 s after the jump, when excitation has almost vanished.
    const only = simulateHawkesOrderFlow({ ...config, manualShocks: [first] })
    expect(only).toMatchObject({ truncated: false, endTime: 1 })
    expect(only.events).toHaveLength(1)
    for (const timestamp of [0, 1, 1.01]) {
      const flow = simulateHawkesOrderFlow({ ...config, manualShocks: [first, { ...first, timestamp }] })
      expect(flow.events).toEqual(only.events)
      expect(flow.truncated).toBe(timestamp <= 1)
      expect(flow.endTime).toBe(timestamp <= 1 ? 0 : 1)
    }
  })

  it('rejects intensity overflow even when all individual parameters are finite', () => {
    expect(() => simulateHawkesOrderFlow({
      ...balanced, alpha: matrix(() => 1e308), duration: 0,
      manualShocks: [{ type: 'MARKET_SWEEP_SELL', timestamp: 0, qty: 1 }],
    })).toThrow(RangeError)
  })

  it('rejects invalid parameters before sampling', () => {
    const mu: Vector6 = [1, 1, 1, 0, 1, 1]
    for (const invalid of [
      { mu }, { alpha: matrix(() => -1) }, { beta: matrix(() => 0) },
      { duration: Infinity }, { maxEvents: 0 }, { seed: 0.25 },
    ]) expect(() => simulateHawkesOrderFlow({ ...balanced, ...invalid })).toThrow()
  })
})

const shocks: ManualShock[] = [
  { timestamp: 2, type: 'CANCEL_STORM_BID', count: 8 },
  { timestamp: 2, type: 'MARKET_SWEEP_SELL', qty: 60 },
  { timestamp: 2, type: 'CANCEL_STORM_ASK', count: 8 },
  { timestamp: 2, type: 'MARKET_SWEEP_BUY', qty: 60 },
]

describe('manual shock input', () => {
  it('sorts a copy, keeps ties stable, includes the endpoint and ignores later shocks', () => {
    const early = { ...shocks[0], timestamp: 0.5 }
    const later = { ...shocks[3], timestamp: 2.01 }
    const input = Object.freeze([shocks[2], later, early, shocks[1]])
    const sorted = [early, shocks[2], shocks[1]]
    const config = { ...balanced, duration: 2, manualShocks: input }
    const reference = { ...config, manualShocks: sorted }
    const flow = simulateHawkesOrderFlow(config)
    expect(flow).toEqual(simulateHawkesOrderFlow(reference))
    expect(flow.events.filter(e => e.shock).map(e => e.shock)).toEqual(sorted)
    const run = runLab1Cascade(config)
    expect(run).toEqual(runLab1Cascade(reference))
    expect(run.tape.filter(e => e.shock).map(e => e.shock)).toEqual(sorted)
  })

  it('rejects malformed types, payloads and times before sorting or replay', () => {
    const malformed: unknown[] = [
      null, undefined, 3, {}, { timestamp: 0, type: 'FOO', qty: 7 },
      { timestamp: 0, type: 'toString', count: 7 }, { timestamp: 0, type: '__proto__', qty: 1 },
      { timestamp: 0, type: ['MARKET_SWEEP_BUY'], qty: 1 },
      ...[-1, NaN, Infinity].map(timestamp => ({ ...shocks[0], timestamp })),
    ]
    for (const { type } of shocks) {
      const key = type.startsWith('MARKET') ? 'qty' : 'count'
      const other = key === 'qty' ? 'count' : 'qty'
      const base = { type, timestamp: 0 }
      malformed.push(base, { ...base, [other]: 7 }, { ...base, qty: 2, count: 1 },
        { ...base, [key]: 7, [other]: undefined })
      for (const value of [0, -1, 0.25, NaN, Infinity, 2 ** 53, '7']) {
        malformed.push({ ...base, [key]: value })
      }
    }
    for (const invalid of malformed) {
      const config = { ...balanced, duration: 0, manualShocks: [shocks[0], invalid as ManualShock] }
      expect(() => simulateHawkesOrderFlow(config)).toThrow(RangeError)
      expect(() => runLab1Cascade(config)).toThrow(RangeError)
    }
  })
})

describe('Lab 1 causal playback', () => {
  it('rejects invalid playback, sizing, placement and seed-book settings before any events', () => {
    for (const invalid of [
      { fps: 0 }, { fps: 0.5 }, { depthLevels: -1 }, { trackedOrderId: 0 }, { lotSize: 1.5 },
      { maxOffsetTicks: -1 }, { maxOffsetTicks: NaN }, { offsetProbability: 0 },
      { offsetProbability: 1.01 }, { initialBook: { ...balanced.initialBook, timestamp: 1 } },
    ]) {
      expect(() => runLab1Cascade({ ...balanced, duration: 0, ...invalid })).toThrow(RangeError)
    }
  })

  it.each(LAB1_PRESETS)('maps every channel to its side and keeps limit orders passive in $name', ({ config }) => {
    const expected = {
      LO_BID: [0, 'limit', 'BUY'], LO_ASK: [1, 'limit', 'SELL'],
      CX_BID: [2, 'cancel', 'BUY'], CX_ASK: [3, 'cancel', 'SELL'],
      MO_BUY: [4, 'market', 'BUY'], MO_SELL: [5, 'market', 'SELL'],
    } as const
    const seen = new Set<number>()
    for (const entry of runLab1Cascade(config).tape) {
      const [channel, action, side] = expected[entry.type]
      expect(entry.channel).toBe(channel)
      expect(entry.action).toBe(action)
      seen.add(entry.channel)
      if (entry.action === 'cancel') {
        expect(entry.cancellations.length).toBeGreaterThan(0)
        for (const result of entry.cancellations) {
          expect(result).toMatchObject({ canceled: true, side })
        }
      } else if (entry.action === 'limit' || entry.action === 'market') {
        expect(entry.order.side).toBe(side)
        if (entry.action === 'limit') {
          expect(entry.result).toMatchObject({ trades: [], filledQty: 0, restingQty: entry.order.qty })
        }
      }
    }
    expect(seen.size).toBe(6)
  })

  it('records a no-op when the only ask is at tick one and no bid can be passive', () => {
    const run = runLab1Cascade({
      ...poisson, seed: 0, duration: 1, mu: [20, 1e-9, 1e-9, 1e-9, 1e-9, 1e-9],
      initialBook: { bids: [], asks: [{ priceTick: 1, quantities: [50] }] }, trackedOrderId: 1,
    })
    expect(run.tape.length).toBeGreaterThan(0)
    for (const entry of run.tape) {
      expect(entry).toMatchObject({ type: 'LO_BID', action: 'noop', reason: 'noValidPassivePrice' })
      expect(entry).not.toHaveProperty('order')
    }
    expect(run.volumes).toEqual({
      initialQty: 50, totalLimitSubmittedQty: 0, currentRestingQty: 50,
      totalCanceledQty: 0, totalPassiveFilledQty: 0, totalAggressiveFilledQty: 0,
    })
    expect(run.frames.at(-1)).toMatchObject({
      eventCount: run.tape.length, bids: [], asks: [{ priceTick: 1, qty: 50, orderCount: 1 }],
      queue: { side: 'SELL', qty: 50, aheadQty: 0 },
    })
  })

  it('improves a wide bid and remembers that price after both sides are swept', () => {
    const run = runLab1Cascade({
      ...poisson, seed: 0, duration: 1, maxEvents: 4, lotSize: 5, offsetProbability: 1,
      mu: [20, 1e-9, 1e-9, 1e-9, 1e-9, 1e-9],
      initialBook: {
        bids: [{ priceTick: 100, quantities: [1] }], asks: [{ priceTick: 110, quantities: [1] }],
      },
      manualShocks: [
        { timestamp: 0.06, type: 'MARKET_SWEEP_SELL', qty: 6 },
        { timestamp: 0.06, type: 'MARKET_SWEEP_BUY', qty: 1 },
      ],
    })
    expect(run.tape).toMatchObject([
      { type: 'LO_BID', order: { priceTick: 101 } },
      { type: 'MO_SELL', result: { filledQty: 6 } },
      { type: 'MO_BUY', result: { filledQty: 1 } },
      { type: 'LO_BID', order: { priceTick: 101 } },
    ])
  })

  it('applies the outward offset on both sides and clamps a legal bid to tick one', () => {
    // With this seed the first geometric offset is two ticks.
    const config = {
      ...poisson, seed: 1, duration: 1, maxEvents: 1, offsetProbability: 0.5, maxOffsetTicks: 4,
      initialBook: { bids: [{ priceTick: 2, quantities: [1] }], asks: [{ priceTick: 3, quantities: [1] }] },
    }
    for (const channel of [0, 1]) {
      const mu: Vector6 = [...quiet]
      mu[channel] = 20
      const { tape } = runLab1Cascade({ ...config, mu })
      expect(tape[0]).toMatchObject({ channel, order: { priceTick: channel === 0 ? 1 : 5 } })
    }
  })

  it('samples cancellation ranks from the remaining queue after each removal', () => {
    const { tape } = runLab1Cascade({
      ...poisson, seed: 1, duration: 0,
      manualShocks: [{ timestamp: 0, type: 'CANCEL_STORM_BID', count: 3 }],
    })
    expect(tape[0]).toMatchObject({ cancellations: [{ orderId: 3 }, { orderId: 1 }, { orderId: 6 }] })
  })

  it.each(shocks)('injects $type into both the queue and kernel without changing the past', shock => {
    const config = { ...balanced, duration: 4 }
    const base = runLab1Cascade(config)
    const forced = runLab1Cascade({ ...config, manualShocks: [shock] })
    const at = shock.timestamp * config.fps
    expect(forced.frames.slice(0, at)).toEqual(base.frames.slice(0, at))
    const past = base.tape.filter(e => e.timestamp < shock.timestamp)
    expect(forced.tape.slice(0, past.length)).toEqual(past)
    const pulse = forced.tape[past.length]
    expect(pulse.shock).toEqual(shock)
    const channel = [2, 5, 3, 4][shocks.findIndex(s => s.type === shock.type)]
    expect(pulse.channel).toBe(channel)
    if (pulse.action === 'cancel' && 'count' in shock) {
      expect(pulse.cancellations).toHaveLength(shock.count)
      for (const c of pulse.cancellations) {
        expect(c).toMatchObject({ canceled: true, side: channel === 2 ? 'BUY' : 'SELL' })
      }
    } else if (pulse.action === 'market' && 'qty' in shock) {
      expect(pulse.result.filledQty).toBe(shock.qty)
      expect(pulse.order.side).toBe(channel === 5 ? 'SELL' : 'BUY')
    } else throw new Error('Incorrect shock action')
    const target = channel === 2 ? 5 : channel === 5 ? 2 : channel === 3 ? 4 : 3
    const jump = forced.frames[at].intensity.crossExcitation[target] -
      base.frames[at].intensity.crossExcitation[target]
    expect(jump).toBeGreaterThan(0)
    expect(jump).toBeCloseTo(config.alpha[target][channel], 12)
    expect(forced.tape.slice(past.length + 1).map(e => e.timestamp))
      .not.toEqual(base.tape.slice(past.length).map(e => e.timestamp))
  })

  it('orders simultaneous pulses stably, stops storms on empty queues and preserves shortfalls', () => {
    const { frames, tape } = runLab1Cascade({
      ...balanced, duration: 0, manualShocks: [
        { timestamp: 0, type: 'CANCEL_STORM_BID', count: 300 },
        { timestamp: 0, type: 'CANCEL_STORM_BID', count: 3 },
        { timestamp: 0, type: 'MARKET_SWEEP_SELL', qty: 75 },
      ],
    })
    expect(tape).toHaveLength(3)
    expect(tape[1]).toMatchObject({ action: 'cancel', cancellations: [] })
    expect(tape[2]).toMatchObject({ action: 'market', result: { unfilledQty: 75 } })
    expect(frames[0]).toMatchObject({ bids: [], queue: null, eventCount: 3, midPriceTick: null })
  })

  it('replays all presets bit-exactly with conserved final L3 volumes and sample-independent tapes', () => {
    for (const { config } of LAB1_PRESETS) {
      const run = runLab1Cascade(config)
      expect(JSON.stringify(runLab1Cascade(config))).toBe(JSON.stringify(run))
      expect(runLab1Cascade({ ...config, fps: 7 }).tape).toEqual(run.tape)
      expect(run.frames[0].queue?.aheadQty).toBe(25)
      expect(run.frames.at(-1)?.eventCount).toBe(run.tape.length)
      expect(run.truncated).toBe(false)
      const v = run.volumes
      expect(v.totalPassiveFilledQty).toBe(v.totalAggressiveFilledQty)
      expect(v.initialQty + v.totalLimitSubmittedQty)
        .toBe(v.currentRestingQty + v.totalCanceledQty + v.totalPassiveFilledQty)
      for (const f of run.frames) {
        if (f.spreadTicks !== null && f.spreadTicks <= 0) throw new Error('Locked frame')
        if ([...f.bids, ...f.asks].some(l => l.qty <= 0)) throw new Error('Empty level')
      }
    }
  })
})

describe('first passive arrival', () => {
  it('R1 restores an empty bid one tick below the sole ask', () => {
    const { tape } = runLab1Cascade({
      ...poisson, seed: 0, duration: 1, maxEvents: 1, offsetProbability: 1,
      mu: [20, 1e-9, 1e-9, 1e-9, 1e-9, 1e-9],
      initialBook: { bids: [], asks: [{ priceTick: 5, quantities: [50] }] },
    })
    expect(tape[0]).toMatchObject({
      type: 'LO_BID', action: 'limit', order: { priceTick: 4 },
      result: { trades: [], filledQty: 0, restingQty: poisson.lotSize },
    })
  })

  it('R2 improves a wide ask by one tick', () => {
    const { tape } = runLab1Cascade({
      ...poisson, seed: 0, duration: 1, maxEvents: 1, offsetProbability: 1,
      mu: [1e-9, 20, 1e-9, 1e-9, 1e-9, 1e-9],
      initialBook: { bids: [{ priceTick: 100, quantities: [50] }], asks: [{ priceTick: 110, quantities: [50] }] },
    })
    expect(tape[0]).toMatchObject({
      type: 'LO_ASK', action: 'limit', order: { priceTick: 109 },
      result: { trades: [], filledQty: 0, restingQty: poisson.lotSize },
    })
  })
})
