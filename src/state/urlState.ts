import { LAB1_PRESETS, LAB2_PRESETS, LAB3_PRESETS, LAB4_PRESETS, LAB4_DEFAULTS } from '../engine/presets'
import { EXECUTION_STRATEGIES, type ExecutionStrategy, type Lab2Config, type Lab3Config,
  type ManualShock, type SampleKind } from '../engine/types'

type Base<L extends number> = { v: 1; lab: L; preset: number; seed: number }
type Book = Base<1> & {
  mu: number; coupling: number; beta: number; lotSize: number; shocks: readonly ManualShock[]
}
type Maker = Base<2> & Pick<Lab2Config,
  'riskAversion' | 'volatility' | 'kappa' | 'horizon' | 'halfSpreadTicks' | 'maxInventory'
> & { toxic: boolean; strength: number }
type Execution = Base<3> & {
  strategy: ExecutionStrategy
  params: Pick<Lab3Config, 'side' | 'targetQty' | 'duration' | 'slices' | 'riskAversion' |
    'sigma' | 'gammaPerm' | 'etaTemp' | 'resilienceRate' | 'transientImpact' | 'povRate'>
}
type Diagnostics = Base<4> & {
  source: 'simulation' | 'local' | SampleKind
  duration: number; returnBinSec: number; ofiBinSec: number; maxLag: number
}
export type UrlState = Book | Maker | Execution | Diagnostics
export type LabProps<L extends UrlState['lab'], S = Extract<UrlState, { lab: L }>> = {
  p: S; set: (state: S) => void
}

export function bookState(preset = 0): Book {
  const c = LAB1_PRESETS[preset].config
  return { v: 1, lab: 1, preset, seed: c.seed, mu: 1, coupling: 1, beta: c.beta[0][0],
    lotSize: c.lotSize, shocks: c.manualShocks ?? [] }
}
export function makerState(preset = 0): Maker {
  const { seed, riskAversion, volatility, kappa, horizon, halfSpreadTicks, maxInventory, toxicFlow } =
    LAB2_PRESETS[preset].config
  return { v: 1, lab: 2, preset, seed, riskAversion, volatility, kappa, horizon, halfSpreadTicks,
    maxInventory, toxic: !!toxicFlow.length, strength: 1 }
}
export function executionState(preset = 0): Execution {
  const { seed, side, targetQty, duration, slices, riskAversion, sigma, gammaPerm, etaTemp,
    resilienceRate, transientImpact, povRate } = LAB3_PRESETS[preset].config
  return { v: 1, lab: 3, preset, seed, strategy: 'ALMGREN_CHRISS',
    params: { side, targetQty, duration, slices, riskAversion, sigma, gammaPerm, etaTemp,
      resilienceRate, transientImpact, povRate } }
}
export function diagnosticState(preset = 0): Diagnostics {
  const { seed, duration, returnBinSec, ofiBinSec, maxLag } = { ...LAB4_DEFAULTS, ...LAB4_PRESETS[preset].config }
  return { v: 1, lab: 4, preset, seed, duration, returnBinSec, ofiBinSec, maxLag, source: 'simulation' }
}

export const maxShocks = 128
export const executionRanges = {
  targetQty: [100, 50000, 100], duration: [5, 300, 5], slices: [2, 120, 1],
  sigma: [0.1, 8, 0.1], gammaPerm: [0, 0.002, 0.00005], etaTemp: [0.0001, 0.03, 0.0001],
  resilienceRate: [0, 3, 0.01], transientImpact: [0, 0.005, 0.0001], povRate: [0.01, 0.9, 0.01],
} as const
export function effectiveEta(c: Execution['params']) {
  return c.etaTemp - 0.5 * c.gammaPerm * (c.duration / c.slices)
}

function between(x: number, min: number, max: number) {
  return Number.isFinite(x) && x >= min && x <= max
}
function integer(x: number, min: number, max: number) {
  return Number.isSafeInteger(x) && between(x, min, max)
}
// Exact shapes keep extra keys (especially local CSV data) out of shared links.
function shape(value: object, template: object) {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === Object.keys(template).length &&
    Object.keys(template).every(k => Object.hasOwn(value, k))
}
function validShock(s: ManualShock, end: number) {
  if (!s || !between(s.timestamp, 0, end) || Object.keys(s).length !== 3) return false
  switch (s.type) {
    case 'MARKET_SWEEP_BUY': case 'MARKET_SWEEP_SELL': return integer(s.qty, 1, 100000)
    case 'CANCEL_STORM_BID': case 'CANCEL_STORM_ASK': return integer(s.count, 1, 1000)
    default: return false
  }
}
function valid(s: UrlState) {
  if (!s || s.v !== 1 || !Number.isSafeInteger(s.seed) || !Number.isInteger(s.preset) || s.preset < 0) return false
  switch (s.lab) {
    case 1:
      return s.preset < LAB1_PRESETS.length && shape(s, bookState()) && between(s.mu, 0.1, 3) &&
        between(s.coupling, 0, 3) && between(s.beta, 1, 14) && integer(s.lotSize, 1, 30) &&
        Array.isArray(s.shocks) && s.shocks.length <= maxShocks &&
        s.shocks.every(shock => validShock(shock, LAB1_PRESETS[s.preset].config.duration))
    case 2:
      return s.preset < LAB2_PRESETS.length && shape(s, makerState()) && between(s.riskAversion, 0.001, 0.25) &&
        between(s.volatility, 0.1, 4) && between(s.kappa, 0.25, 6) && between(s.strength, 0.1, 2) &&
        between(s.halfSpreadTicks, 0.5, 5) && integer(s.maxInventory, 5, 200) && typeof s.toxic === 'boolean' &&
        (s.horizon === 'stationary' || s.horizon === 'finite')
    case 3: {
      const c = s.params
      const template = executionState()
      return s.preset < LAB3_PRESETS.length && shape(s, template) && shape(c, template.params) &&
        EXECUTION_STRATEGIES.includes(s.strategy) && (c.side === 'BUY' || c.side === 'SELL') &&
        Object.entries(executionRanges).every(([k, [lo, hi]]) => between(c[k as keyof typeof executionRanges], lo, hi)) &&
        Number.isInteger(c.targetQty) && Number.isInteger(c.slices) && effectiveEta(c) > 0 &&
        (c.riskAversion === 0 || between(c.riskAversion, 1e-6, 0.1))
    }
    case 4:
      return s.preset < LAB4_PRESETS.length && shape(s, diagnosticState()) &&
        ['simulation', 'local', 'hawkes_bursty', 'poisson_calm'].includes(s.source) &&
        between(s.duration, 10, 300) && between(s.returnBinSec, 0.05, 5) &&
        between(s.ofiBinSec, 0.1, 10) && integer(s.maxLag, 1, 100)
    default: return false
  }
}

// All v1 keys and enum values are ASCII. Reject noncanonical padding bits too.
const base64url = (json: string) => btoa(json).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
export function encodeUrlState(state: UrlState): string {
  if (!valid(state)) throw new RangeError('Invalid experiment settings')
  return '#s=' + base64url(JSON.stringify(state))
}
export function decodeUrlState(hash: string): UrlState {
  try {
    if (hash.length <= 32768 && /^#s=[A-Za-z0-9_-]+$/.test(hash)) {
      const payload = hash.slice(3)
      const json = atob(payload.replaceAll('-', '+').replaceAll('_', '/'))
      if (base64url(json) === payload) {
        const state = JSON.parse(json)
        if (valid(state)) return state
      }
    }
  } catch { /* An invalid external link always opens the default book. */ }
  return bookState()
}
