import { Prng } from './prng'
import { ORDER_FLOW_TYPES } from './types'
import type {
  Channel, FlowConfig, FlowEvent, FlowResult, HawkesParams, Intensity, ManualShock, Matrix6, Vector6,
} from './types'

const D = ORDER_FLOW_TYPES.length
const zeros = (): Vector6 => [0, 0, 0, 0, 0, 0]
const sum = (v: Vector6) => v.reduce((s, x) => s + x, 0)

function validateMatrix(matrix: Matrix6, strictlyPositive: boolean): void {
  if (matrix.length !== D) throw new RangeError('Expected six rows')
  for (const row of matrix) {
    if (row.length !== D) throw new RangeError('Expected six columns')
    for (const x of row) {
      if (!Number.isFinite(x) || x < 0 || (strictlyPositive && x === 0)) {
        throw new RangeError('Invalid matrix entry')
      }
    }
  }
}

/**
 * For nonnegative G, x > rho(G) iff xI-G is a nonsingular M-matrix,
 * equivalently all its leading principal minors are positive. This works
 * even for disconnected blocks, Jordan chains and periodic classes.
 *
 * Bisect ordered positive binary64 encodings (at most 63 probes). Evaluate
 * signs exactly for the supplied doubles via common integer scaling and
 * fraction-free Bareiss elimination. Return the lower adjacent double so
 * rho < 1 is reliable even one representable step from criticality.
 */
export function spectralRadius(g: Matrix6): number {
  validateMatrix(g, false)
  const bits = new DataView(new ArrayBuffer(8))
  const encode = (x: number) => {
    bits.setFloat64(0, x)
    return bits.getBigUint64(0)
  }
  const exponent = (x: bigint) => (x >> 52n) || 1n
  const unit = 1n << 52n
  const entries = g.map(row => row.map(x => x === 0 ? 0n : encode(x)))
  const minExponent = entries.flat().reduce((m, x) => x && exponent(x) < m ? exponent(x) : m, 2047n)
  if (minExponent === 2047n) return 0

  function aboveRadius(probe: bigint): boolean {
    const base = exponent(probe) < minExponent ? exponent(probe) : minExponent
    function scaled(x: bigint): bigint {
      if (x === 0n) return 0n
      const significand = x < unit ? x : unit + x % unit
      return significand << (exponent(x) - base)
    }
    const shift = scaled(probe)
    const a = entries.map((row, i) => row.map((x, j) => (i === j ? shift : 0n) - scaled(x)))
    let divisor = 1n
    for (let k = 0; k < D; k++) {
      const pivot = a[k][k]
      if (pivot <= 0n) return false
      for (let i = k + 1; i < D; i++) {
        for (let j = k + 1; j < D; j++) {
          a[i][j] = (pivot * a[i][j] - a[i][k] * a[k][j]) / divisor
        }
      }
      divisor = pivot
    }
    return true
  }

  let lo = 0n
  let hi = encode(Infinity)
  while (hi - lo > 1n) {
    const mid = (hi + lo) >> 1n
    if (aboveRadius(mid)) hi = mid
    else lo = mid
  }
  bits.setBigUint64(0, lo)
  return bits.getFloat64(0)
}

export function branchingMatrix({ alpha, beta }: HawkesParams): Matrix6 {
  validateMatrix(alpha, false)
  validateMatrix(beta, true)
  return alpha.map((row, i) => row.map((x, j) => x / beta[i][j])) as Matrix6
}

/** Rows are targets, columns sources. Reading at a future time never
 * advances state, so playback sampling does not change the event path. */
export class HawkesState {
  private readonly r = Array.from({ length: D }, zeros)
  private time = 0
  private readonly params: HawkesParams

  constructor(params: HawkesParams) {
    const { mu, alpha, beta } = params
    if (mu.length !== D || !Number.isFinite(sum(mu))) throw new RangeError('Invalid background')
    for (const x of mu) {
      if (!(x > 0)) throw new RangeError('Expected positive background')
    }
    validateMatrix(alpha, false)
    validateMatrix(beta, true)
    this.params = params
  }

  private elapsed(timestamp: number): number {
    if (!Number.isFinite(timestamp) || timestamp < this.time) throw new RangeError('Invalid Hawkes time')
    return timestamp - this.time
  }

  jump(timestamp: number, channel: Channel): void {
    const dt = this.elapsed(timestamp)
    const { alpha, beta } = this.params
    for (let i = 0; i < D; i++) {
      for (let j = 0; j < D; j++) this.r[i][j] *= Math.exp(-beta[i][j] * dt)
      this.r[i][channel] += alpha[i][channel]
    }
    this.time = timestamp
  }

  at(timestamp: number): Intensity {
    const dt = this.elapsed(timestamp)
    const { mu, beta } = this.params
    const self = zeros()
    const cross = zeros()
    const total = zeros()
    for (let i = 0; i < D; i++) {
      for (let j = 0; j < D; j++) {
        const value = this.r[i][j] * Math.exp(-beta[i][j] * dt)
        if (i === j) self[i] = value
        else cross[i] += value
      }
      total[i] = mu[i] + self[i] + cross[i]
    }
    const totals = {
      background: sum(mu), selfExcitation: sum(self), crossExcitation: sum(cross), totalIntensity: sum(total),
    }
    if (!Number.isFinite(totals.totalIntensity)) throw new RangeError('Intensity overflow')
    return {
      background: [...mu], selfExcitation: self, crossExcitation: cross, totalIntensity: total, totals,
    }
  }
}

const forcedChannels: Record<ManualShock['type'], Channel> = {
  CANCEL_STORM_BID: 2, CANCEL_STORM_ASK: 3, MARKET_SWEEP_BUY: 4, MARKET_SWEEP_SELL: 5,
}

function parseShock(shock: ManualShock): ManualShock {
  if (!shock || typeof shock !== 'object') throw new RangeError('Invalid manual shock')
  const { type, timestamp } = shock
  if (!Number.isFinite(timestamp) || timestamp < 0) throw new RangeError('Invalid shock time')
  switch (type) {
    case 'MARKET_SWEEP_BUY':
    case 'MARKET_SWEEP_SELL': {
      const { qty } = shock
      if ('count' in shock || !Number.isSafeInteger(qty) || qty <= 0) {
        throw new RangeError('Market sweeps require positive qty and no count')
      }
      return { type, timestamp, qty }
    }
    case 'CANCEL_STORM_BID':
    case 'CANCEL_STORM_ASK': {
      const { count } = shock
      if ('qty' in shock || !Number.isSafeInteger(count) || count <= 0) {
        throw new RangeError('Cancellation storms require positive count and no qty')
      }
      return { type, timestamp, count }
    }
    default:
      throw new RangeError('Unknown shock type')
  }
}

function selectChannel(rates: Vector6, mark: number): Channel {
  for (let i = 0; i < D - 1; i++) {
    if (mark < rates[i]) return i as Channel
    mark -= rates[i]
  }
  return 5
}

export function simulateHawkesOrderFlow(config: FlowConfig): FlowResult {
  const { duration, seed, maxEvents = 8000, manualShocks = [] } = config
  if (!Number.isFinite(duration) || duration < 0 || !Number.isSafeInteger(maxEvents) || maxEvents <= 0) {
    throw new RangeError('Invalid simulation horizon or event cap')
  }
  if (!Array.isArray(manualShocks)) throw new RangeError('Expected a list of manual shocks')
  const shocks = Array.from(manualShocks, parseShock)
  shocks.sort((a, b) => a.timestamp - b.timestamp)
  const rng = new Prng(seed)
  const state = new HawkesState(config)
  const rho = spectralRadius(branchingMatrix(config))
  const events: FlowEvent[] = []
  let t = 0
  let nextShock = 0
  let bound = state.at(t).totals.totalIntensity
  while (true) {
    const proposal = t + rng.nextExp(bound)
    const shock = shocks[nextShock]
    let event: FlowEvent
    if (shock && shock.timestamp <= duration && shock.timestamp <= proposal) {
      t = shock.timestamp
      const channel = forcedChannels[shock.type]
      event = { timestamp: t, channel, type: ORDER_FLOW_TYPES[channel], shock }
      nextShock++
    } else {
      if (proposal > duration) break
      t = proposal
      const rates = state.at(t)
      const intensity = rates.totals.totalIntensity
      // A rejection tightens the envelope but leaves the last jump intact.
      if (rng.nextFloat() * bound >= intensity) {
        bound = intensity
        continue
      }
      const channel = selectChannel(rates.totalIntensity, rng.nextFloat() * intensity)
      event = { timestamp: t, channel, type: ORDER_FLOW_TYPES[channel] }
    }
    // At capacity, look through rejected proposals. Only an accepted event
    // or in-horizon shock proves that something was actually omitted.
    if (events.length === maxEvents) {
      return { events, rho, isStationary: rho < 1, truncated: true, endTime: events[maxEvents - 1].timestamp }
    }
    events.push(event)
    state.jump(t, event.channel)
    bound = state.at(t).totals.totalIntensity
  }
  return { events, rho, isStationary: rho < 1, truncated: false, endTime: duration }
}
