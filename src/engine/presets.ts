import type { Lab1Config, Lab2Config, Lab3Config, Lab4Config, Matrix6, Vector6 } from './types'

function row(x: number): Vector6 {
  return [x, x, x, x, x, x]
}

function matrix(x: number): Matrix6 {
  return [row(x), row(x), row(x), row(x), row(x), row(x)]
}

function liquidMarket(): Lab1Config {
  const levels = (step: number) => Array.from({ length: 30 }, (_, i) => ({
    priceTick: (step === 1 ? 10001 : 10000) + step * i,
    quantities: [4, 6, 5, 3, 7, 5],
  }))
  return {
    seed: 179, duration: 20, fps: 60, depthLevels: 8, maxEvents: 8000,
    initialBook: { bids: levels(-1), asks: levels(1) },
    trackedOrderId: 6, maxOffsetTicks: 4, offsetProbability: 0.66, lotSize: 5,
    mu: [5, 5, 2, 2, 2, 2],
    // Columns are triggering actions, in canonical LO, CX, MO order.
    alpha: [
      [0.6, 0.1, 0.4, 0, 0.1, 0.6],
      [0.1, 0.6, 0, 0.4, 0.6, 0.1],
      [0.2, 0, 0.5, 0.1, 0, 0.5],
      [0, 0.2, 0.1, 0.5, 0.5, 0],
      [0.1, 0, 0, 0.6, 0.8, 0.1],
      [0, 0.1, 0.6, 0, 0.1, 0.8],
    ],
    beta: matrix(6),
  }
}

const crash = liquidMarket()
crash.seed = 475
crash.alpha[2][2] = 2.3
crash.alpha[5][2] = 2.4
crash.alpha[2][5] = 1.5
crash.manualShocks = [
  { type: 'CANCEL_STORM_BID', timestamp: 7, count: 24 },
  { type: 'MARKET_SWEEP_SELL', timestamp: 7.25, qty: 60 },
]

const momentum = liquidMarket()
momentum.seed = 723
momentum.alpha[4][4] = 3.4
momentum.alpha[3][4] = 1.2
momentum.alpha[4][3] = 1.5
momentum.manualShocks = [
  { type: 'MARKET_SWEEP_BUY', timestamp: 6, qty: 75 },
  { type: 'MARKET_SWEEP_BUY', timestamp: 6.5, qty: 50 },
]

export const LAB1_PRESETS = [
  { name: 'Balanced Liquid Market', config: liquidMarket() },
  { name: 'Cancel-Driven Mini Flash Crash', config: crash },
  { name: 'Buy-Side Momentum Burst', config: momentum },
  { name: 'Independent Poisson Null (α = 0)', config: { ...liquidMarket(), alpha: matrix(0) } },
] as const

function marketMaking(): Lab2Config {
  const { mu, alpha, beta, initialBook } = liquidMarket()
  return {
    seed: 173, duration: 30, fps: 30, maxEvents: 8000, initialBook,
    mu, alpha, beta, offsetProbability: 0.55, maxOffsetTicks: 4, lotSize: 5,
    tickSize: 0.01, riskAversion: 0.1, volatility: 1, kappa: 2,
    horizon: 'stationary', tauMin: 0.1, tauEff: 2, halfSpreadTicks: 0.5,
    quoteQty: 5, maxInventory: 80, toxicFlow: [], vpinBucketVolume: 40, vpinWindowBuckets: 8,
  }
}

export const LAB2_DEFAULTS = marketMaking()
export const LAB2_PRESETS: { name: string; config: Lab2Config }[] = [
  { name: 'Calm Mean-Reverting Flow', config: marketMaking() },
  {
    name: 'Toxic Informed Sell Wave',
    config: {
      ...marketMaking(), seed: 475, volatility: 1.5,
      toxicFlow: [{ startTime: 7, endTime: 16, direction: 'SELL', intervalSec: 0.5, qty: 35 }],
    },
  },
  {
    name: 'High-Volatility Inventory Stress',
    config: {
      ...marketMaking(), seed: 723, volatility: 2.5, riskAversion: 0.008, horizon: 'finite',
      tauMin: 1, mu: [6, 6, 3, 3, 3, 3],
      toxicFlow: [
        { startTime: 3, endTime: 7, direction: 'SELL', intervalSec: 0.5, qty: 30 },
        { startTime: 12, endTime: 22, direction: 'BUY', intervalSec: 0.4, qty: 25 },
      ],
    },
  },
]

export const LAB3_DEFAULTS: Lab3Config = {
  seed: 173, targetQty: 10000, duration: 60, slices: 30, side: 'SELL',
  initialMidTick: 10000, tickSize: 0.01, halfSpread: 0.5, sigma: 1,
  gammaPerm: 0.0002, etaTemp: 0.004, riskAversion: 0.00001,
  resilienceRate: 0.6, transientImpact: 0.0005, povRate: 0.12, baseMarketVolumePerSlice: 2400, mcPaths: 120,
}
export const LAB3_PRESETS: { name: string; config: Lab3Config }[] = [
  { name: 'Institutional Block Liquidation', config: { ...LAB3_DEFAULTS } },
  {
    name: 'Illiquid Thin-Book Stress',
    config: {
      ...LAB3_DEFAULTS, seed: 476, halfSpread: 2, gammaPerm: 0.0008, etaTemp: 0.015,
      resilienceRate: 0.12, transientImpact: 0.003, baseMarketVolumePerSlice: 1000,
    },
  },
  {
    name: 'High-Volatility Urgency',
    config: { ...LAB3_DEFAULTS, seed: 724, side: 'BUY', sigma: 4, riskAversion: 0.0001, povRate: 0.2 },
  },
]
export const LAB4_DEFAULTS = {
  seed: 173, duration: 60, kind: 'hawkes_bursty', tickSize: 0.01,
  maxLag: 25, returnBinSec: 0.25, ofiBinSec: 1,
} satisfies Lab4Config
export const LAB4_PRESETS: { name: string; config: Lab4Config }[] = [
  { name: 'Clustered Hawkes flow', config: { ...LAB4_DEFAULTS } },
  { name: 'Independent Poisson flow', config: { ...LAB4_DEFAULTS, kind: 'poisson_calm' } },
]
