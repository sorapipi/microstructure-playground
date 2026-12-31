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

export const LAB2_DEFAULTS: Lab2Config = { seed: 173, riskAversion: 0.1, volatility: 1 }
export const LAB3_DEFAULTS: Lab3Config = { seed: 173, targetQty: 100, duration: 60 }
export const LAB4_DEFAULTS: Lab4Config = { seed: 173, duration: 60 }
