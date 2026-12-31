import { Prng } from './prng'
import { EXECUTION_STRATEGIES } from './types'
import type {
  AlmgrenChrissParams, AlmgrenChrissSchedule, EfficientFrontier, ExecutionPlan, ExecutionResult,
  ExecutionSlice, ExecutionStrategy, FrontierPoint, ISDistribution, Lab3Config, Lab3Result,
} from './types'

function finite(x: number): number {
  if (!Number.isFinite(x)) throw new RangeError('Execution arithmetic overflow')
  return x
}

function validateSchedule(c: AlmgrenChrissParams) {
  if (!c) throw new RangeError('Missing schedule parameters')
  const { targetQty, duration, slices, gammaPerm, etaTemp, halfSpread, sigma, riskAversion } = c
  if (!Number.isSafeInteger(targetQty) || targetQty <= 0 || !Number.isSafeInteger(slices) ||
      slices < 1 || slices >= 2 ** 32 - 1 ||
      ![duration, etaTemp, sigma].every(x => Number.isFinite(x) && x > 0) ||
      ![gammaPerm, halfSpread, riskAversion].every(x => Number.isFinite(x) && x >= 0)) {
    throw new RangeError('Invalid Almgren-Chriss parameters')
  }
  const tau = duration / slices
  const etaTilde = etaTemp - 0.5 * gammaPerm * tau
  if (tau <= 0 || etaTilde <= 0) throw new RangeError('Require positive time step and convex cost')
  return { tau, etaTilde }
}

function differences(x: number[]) {
  return x.slice(1).map((remaining, i) => x[i] - remaining)
}

function moments(c: AlmgrenChrissParams, holdings: number[], trades: number[]) {
  const { targetQty: q, gammaPerm, halfSpread, sigma } = c
  const { tau, etaTilde } = validateSchedule(c)
  const squares = (sum: number, x: number) => sum + x * x
  const expectedISTicks = 0.5 * gammaPerm * q * q + halfSpread * q +
    etaTilde / tau * trades.reduce(squares, 0)
  const varianceISTicks = sigma ** 2 * tau * holdings.slice(1, -1).reduce(squares, 0)
  return { expectedISTicks: finite(expectedISTicks), varianceISTicks: finite(varianceISTicks) }
}

export function computeAlmgrenChrissSchedule(c: AlmgrenChrissParams): AlmgrenChrissSchedule {
  const { tau, etaTilde } = validateSchedule(c)
  const { targetQty: q, slices: n, riskAversion, sigma } = c
  const ratio = riskAversion * sigma ** 2 * tau ** 2 / (2 * etaTilde)
  // acosh(1 + ratio) without rounding the argument to 1 on fine grids.
  // Only interior points use decay, so even an infinite ratio gives zero weight.
  const decay = ratio === 0 ? 0 : 2 * Math.asinh(Math.sqrt(ratio / 2))
  const holdingsExact = [q]
  for (let k = 1; k < n; k++) {
    const weight = decay === 0 ? 1 - k / n :
      Math.exp(-decay * k) * Math.expm1(-2 * decay * (n - k)) / Math.expm1(-2 * decay * n)
    holdingsExact.push(q * weight)
  }
  holdingsExact.push(0)
  const tradesExact = differences(holdingsExact)
  // Rounding the decreasing inventory, rather than each child, conserves Q by telescoping.
  const holdings = holdingsExact.map(Math.round)
  return {
    tau, etaTilde, holdingsExact, tradesExact, holdings, trades: differences(holdings),
    ...moments(c, holdingsExact, tradesExact),
  }
}

function validateSimulation(c: Lab3Config) {
  validateSchedule(c)
  const { side, seed, povRate, mcPaths = 120, initialMidTick, tickSize, baseMarketVolumePerSlice } = c
  if ((side !== 'SELL' && side !== 'BUY') || !Number.isSafeInteger(seed) ||
      !Number.isSafeInteger(mcPaths) || mcPaths < 1 || mcPaths >= 2 ** 32 ||
      ![initialMidTick, tickSize].every(x => Number.isFinite(x) && x > 0) ||
      !Number.isSafeInteger(baseMarketVolumePerSlice) || baseMarketVolumePerSlice <= 0 ||
      ![c.resilienceRate, c.transientImpact].every(x => Number.isFinite(x) && x >= 0) ||
      !Number.isFinite(povRate) || povRate <= 0 || povRate >= 1) {
    throw new RangeError('Invalid execution settings')
  }
  return mcPaths
}

type Path = Pick<Lab3Result, 'priceIncrements' | 'marketVolumes'>
type Plans = Record<ExecutionStrategy, ExecutionPlan>

function samplePath(c: Lab3Config, rng: Prng): Path {
  const priceIncrements = []
  const marketVolumes = []
  const scale = c.sigma * Math.sqrt(c.duration / c.slices)
  for (let k = 0; k < c.slices; k++) {
    priceIncrements.push(scale * rng.nextNormal())
    const volume = Math.max(1, Math.round(c.baseMarketVolumePerSlice * (0.5 + rng.nextFloat())))
    if (!Number.isSafeInteger(volume)) throw new RangeError('Market volume overflow')
    marketVolumes.push(volume)
  }
  return { priceIncrements, marketVolumes }
}

function participation(c: Lab3Config, volumes: number[]): ExecutionPlan {
  const holdings = [c.targetQty]
  const ratio = c.povRate / (1 - c.povRate)
  for (let i = 0; i < c.slices; i++) {
    const take = i === c.slices - 1 ? holdings[i] : Math.min(holdings[i], Math.round(ratio * volumes[i]))
    holdings.push(holdings[i] - take)
  }
  return { holdings, trades: differences(holdings) }
}

function initialPlans(c: Lab3Config, path: Path, schedule: AlmgrenChrissSchedule): Plans {
  const holdings = [c.targetQty, ...Array<number>(c.slices).fill(0)]
  const twap = computeAlmgrenChrissSchedule({ ...c, riskAversion: 0 })
  return {
    IMMEDIATE_SWEEP: { holdings, trades: differences(holdings) },
    TWAP: { holdings: twap.holdings, trades: twap.trades },
    POV: participation(c, path.marketVolumes),
    ALMGREN_CHRISS: { holdings: schedule.holdings, trades: schedule.trades },
  }
}

function byStrategy<T>(get: (s: ExecutionStrategy) => T): Record<ExecutionStrategy, T> {
  return {
    IMMEDIATE_SWEEP: get('IMMEDIATE_SWEEP'), TWAP: get('TWAP'),
    POV: get('POV'), ALMGREN_CHRISS: get('ALMGREN_CHRISS'),
  }
}

function bps(c: Lab3Config, ticks: number) {
  return finite(1e4 * ticks / (c.targetQty * c.initialMidTick))
}

// The frontier is the continuous A-C benchmark without transient impact.
// Markers use the actual integer plans, conditional on the first volume path.
function frontier(c: Lab3Config, plans: Plans): EfficientFrontier {
  const { etaTilde, tau } = validateSchedule(c)
  const point = (m: { expectedISTicks: number; varianceISTicks: number }): FrontierPoint => {
    const stdISTicks = Math.sqrt(m.varianceISTicks)
    return {
      expectedISTicks: m.expectedISTicks, stdISTicks,
      expectedISBps: bps(c, m.expectedISTicks), stdISBps: bps(c, stdISTicks),
    }
  }
  const scale = 2 * etaTilde / (c.sigma * tau) ** 2
  const points = Array.from({ length: 25 }, (_, i) => {
    const riskAversion = i === 0 ? 0 : scale * 10 ** (-7 + 11 * (i - 1) / 23)
    return { riskAversion, ...point(computeAlmgrenChrissSchedule({ ...c, riskAversion })) }
  })
  const markers = byStrategy(s => point(moments(c, plans[s].holdings, plans[s].trades)))
  return { points, markers }
}

export function computeEfficientFrontier(c: Lab3Config): EfficientFrontier {
  validateSimulation(c)
  const path = samplePath(c, new Prng(c.seed))
  return frontier(c, initialPlans(c, path, computeAlmgrenChrissSchedule(c)))
}

function execute(
  c: Lab3Config, plan: ExecutionPlan, path: Path, schedule: AlmgrenChrissSchedule, record: boolean,
): Omit<ExecutionResult, 'distribution'> {
  const { tau, etaTilde } = schedule
  const d = c.side === 'BUY' ? 1 : -1
  const recovery = Math.exp(-c.resilienceRate * tau)
  const slices: ExecutionSlice[] = []
  let transient = 0
  let noise = 0
  let permanentCost = 0
  let temporaryAndSpreadCost = 0
  let timingNoiseCost = 0
  let transientCost = 0
  for (let i = 0; i < c.slices; i++) {
    const qty = plan.trades[i]
    const remaining = plan.holdings[i + 1]
    const permanent = c.gammaPerm * (c.targetQty - plan.holdings[i] + qty / 2)
    const transientBefore = transient * recovery
    const temporary = c.halfSpread + etaTilde * qty / tau + transientBefore
    // Charge half the current permanent jump. The additive cost of resilience
    // is sum(n_k * I_k^-), so the sweep has zero carry cost at every rho.
    permanentCost += qty * permanent
    temporaryAndSpreadCost += qty * temporary
    transientCost += qty * transientBefore
    timingNoiseCost += d * qty * noise
    const executionPrice = qty ? c.initialMidTick + noise + d * (permanent + temporary) : null
    transient = transientBefore + c.transientImpact * qty
    // Draw k arrives AFTER trade k. Its exposure is exactly x_k (zero at N).
    noise += path.priceIncrements[i]
    if (record) {
      const fundamental = c.initialMidTick + noise
      slices.push({
        timestamp: (i + 1) * tau, qty, remaining, fundamental,
        permanentMid: fundamental + d * c.gammaPerm * (c.targetQty - remaining),
        transientBefore, transientAfter: finite(transient), executionPrice,
      })
    }
  }
  const totalIS = finite(permanentCost + temporaryAndSpreadCost + timingNoiseCost)
  return {
    ...plan, slices, permanentCost, temporaryAndSpreadCost, timingNoiseCost, transientCost,
    totalIS, isBps: bps(c, totalIS), isCurrency: finite(totalIS * c.tickSize),
  }
}

function distribution(samples: number[]): ISDistribution {
  samples.sort((a, b) => a - b)
  const n = samples.length
  const lo = samples[0]
  const hi = samples[n - 1]
  const meanBps = lo === hi ? lo : samples.reduce((sum, x) => sum + x, 0) / n
  const stdBps = Math.sqrt(samples.reduce((sum, x) => sum + (x - meanBps) ** 2, 0) / n)
  const percentile = (p: number) => {
    const index = p * (n - 1)
    const left = Math.floor(index)
    return samples[left] + (index - left) * (samples[Math.ceil(index)] - samples[left])
  }
  const count = lo === hi ? 1 : Math.min(30, Math.ceil(Math.sqrt(n)))
  const width = (hi - lo) / count
  const histogram = Array.from({ length: count }, (_, i) => ({
    lowerBps: lo + i * width, upperBps: i === count - 1 ? hi : lo + (i + 1) * width, count: 0,
  }))
  let bin = 0
  for (const value of samples) {
    while (bin + 1 < count && value >= histogram[bin].upperBps) bin++
    histogram[bin].count++
  }
  return { meanBps, stdBps, p50Bps: percentile(0.5), p95Bps: percentile(0.95), histogram }
}

export function runLab3OptimalExecution(c: Lab3Config): Lab3Result {
  const paths = validateSimulation(c)
  const rng = new Prng(c.seed)
  const schedule = computeAlmgrenChrissSchedule(c)
  const first = samplePath(c, rng)
  const plans = initialPlans(c, first, schedule)
  const preview = byStrategy(s => execute(c, plans[s], first, schedule, true))
  const samples = byStrategy(s => [preview[s].isBps])
  for (let i = 1; i < paths; i++) {
    const path = samplePath(c, rng)
    const pov = participation(c, path.marketVolumes)
    for (const s of EXECUTION_STRATEGIES) {
      samples[s].push(execute(c, s === 'POV' ? pov : plans[s], path, schedule, false).isBps)
    }
  }
  return {
    ...first, schedule, frontier: frontier(c, plans),
    strategies: byStrategy(s => ({ ...preview[s], distribution: distribution(samples[s]) })),
  }
}
