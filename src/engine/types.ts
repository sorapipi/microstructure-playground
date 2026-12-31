// OrderBook validates these as positive safe integers at its boundary.
export type PriceTick = number
export type Qty = number
export type OrderId = number
export type Side = 'BUY' | 'SELL'

export interface MarketOrder {
  side: Side
  qty: Qty
  timestamp: number
  owner?: string
}
export interface LimitOrder extends MarketOrder {
  priceTick: PriceTick
}
export interface RestingOrder extends LimitOrder {
  orderId: OrderId
}
export interface Trade {
  timestamp: number
  priceTick: PriceTick
  qty: Qty
  passiveOrderId: OrderId
  aggressiveOrderId: OrderId
  aggressorSide: Side
}
export interface Execution {
  orderId: OrderId
  trades: Trade[]
  filledQty: number
}
export interface LimitResult extends Execution {
  restingQty: number
  status: 'RESTING' | 'PARTIALLY_FILLED' | 'FILLED'
}
export interface MarketResult extends Execution {
  unfilledQty: number
  avgPriceTick: number | null
}
export type CancelResult =
  | { canceled: false; canceledQty: 0 }
  | { canceled: true; canceledQty: Qty; priceTick: PriceTick; side: Side }

export interface QueuePosition {
  priceTick: PriceTick
  side: Side
  qty: Qty
  aheadQty: number
  aheadCount: number
  levelTotalQty: Qty
}
export interface DepthLevel {
  priceTick: PriceTick
  qty: Qty
  cumulativeQty: Qty
  orderCount: number
}
export interface DepthSnapshot {
  bids: DepthLevel[]
  asks: DepthLevel[]
  bestBid: PriceTick | null
  bestAsk: PriceTick | null
  spreadTicks: number | null
  midPriceTick: number | null
}
export interface InitialLevel {
  priceTick: PriceTick
  quantities: readonly Qty[]
}
export interface InitialBook {
  bids: readonly InitialLevel[]
  asks: readonly InitialLevel[]
  timestamp?: number
}
export interface VolumeLedger {
  initialQty: number
  // Only limit volume entering the queues. Marketable volume is aggressive.
  totalLimitSubmittedQty: number
  currentRestingQty: number
  totalCanceledQty: number
  totalPassiveFilledQty: number
  totalAggressiveFilledQty: number
}

export const ORDER_FLOW_TYPES = [
  'LO_BID', 'LO_ASK', 'CX_BID', 'CX_ASK', 'MO_BUY', 'MO_SELL',
] as const
export type OrderFlowType = typeof ORDER_FLOW_TYPES[number]
export type Channel = 0 | 1 | 2 | 3 | 4 | 5
export type Vector6 = [number, number, number, number, number, number]
export type Matrix6 = [Vector6, Vector6, Vector6, Vector6, Vector6, Vector6]
export interface HawkesParams {
  mu: Vector6
  alpha: Matrix6
  beta: Matrix6
}

// Each forced pulse is one jump. A cancellation storm attempts 'count'
// front-weighted cancellations, a sweep submits 'qty' in one market order.
export type ManualShock = { timestamp: number } & (
  | { type: 'MARKET_SWEEP_SELL' | 'MARKET_SWEEP_BUY'; qty: Qty }
  | { type: 'CANCEL_STORM_BID' | 'CANCEL_STORM_ASK'; count: number }
)
export interface FlowConfig extends HawkesParams {
  seed: number
  duration: number
  maxEvents?: number
  manualShocks?: readonly ManualShock[]
}
export interface FlowEvent {
  timestamp: number
  channel: Channel
  type: OrderFlowType
  shock?: ManualShock
}
export interface Intensity {
  background: Vector6
  selfExcitation: Vector6
  crossExcitation: Vector6
  totalIntensity: Vector6
  totals: { background: number; selfExcitation: number; crossExcitation: number; totalIntensity: number }
}
export interface FlowResult {
  events: FlowEvent[]
  rho: number
  isStationary: boolean
  truncated: boolean
  endTime: number
}
export interface Lab1Config extends FlowConfig {
  initialBook: InitialBook
  offsetProbability: number
  maxOffsetTicks: number
  lotSize: Qty
  fps: number
  depthLevels: number
  trackedOrderId: OrderId
}
export type TapeEntry = FlowEvent & (
  | { action: 'noop'; reason: 'noValidPassivePrice' }
  | { action: 'limit'; order: LimitOrder; result: LimitResult }
  | { action: 'market'; order: MarketOrder; result: MarketResult }
  | { action: 'cancel'; cancellations: (CancelResult & { orderId: OrderId })[] }
)
export interface CascadeFrame extends DepthSnapshot {
  timestamp: number
  eventCount: number
  queue: QueuePosition | null
  intensity: Intensity
}
export interface Lab1Result extends Omit<FlowResult, 'events'> {
  tape: TapeEntry[]
  frames: CascadeFrame[]
  trackedOrderId: OrderId
  volumes: VolumeLedger
}

export type SampleKind = 'hawkes_bursty' | 'poisson_calm'
export interface DiagnosticSettings {
  maxLag?: number
  ofiBinSec?: number
  returnBinSec?: number
}
export interface Lab4Config extends DiagnosticSettings {
  seed: number
  duration: number
  kind?: SampleKind
  tickSize?: number
  observations?: MicrostructureObservationStream
}
export interface QuoteObservation {
  timestamp: number
  bidPrice: number
  bidQty: number
  askPrice: number
  askQty: number
}
export interface MicrostructureObservationStream {
  trades: { timestamp: number; price: number; qty: number; sign: -1 | 1 }[]
  quotes: QuoteObservation[]
  eventTimestamps: number[]
}
export interface CsvParseResult {
  schema: 'l1' | 'events'
  observations: MicrostructureObservationStream
  rowCount: number
  truncated: boolean
  warnings: string[]
}
export interface ImpactPoint { ofi: number; deltaP: number }
export interface ImpactRegression {
  slope: number
  intercept: number
  stdError: number
  tStat: number | null
  rSquared: number | null
  sampleCount: number
  scatter: ImpactPoint[]
}

export interface ToxicBurst {
  startTime: number
  endTime: number
  direction: Side
  intervalSec: number
  qty: Qty
}
export interface Lab2Config extends Omit<Lab1Config, 'depthLevels' | 'trackedOrderId'> {
  tickSize: number
  riskAversion: number // gamma
  volatility: number // sigma, ticks / sqrt(second)
  kappa: number
  horizon: 'finite' | 'stationary'
  tauMin: number
  tauEff: number
  halfSpreadTicks: number
  quoteQty: Qty
  maxInventory: Qty
  toxicFlow: readonly ToxicBurst[]
  vpinBucketVolume: Qty
  vpinWindowBuckets: number
  markoutHorizonsSec?: readonly number[]
}
export interface QuoteInputs {
  midTick: number
  inventory: number
  gamma: number
  sigma: number
  kappa: number
  tau: number
  bestBid?: PriceTick | null
  bestAsk?: PriceTick | null
  maxInventory?: Qty
}
export interface Quotes {
  reservationPrice: number
  spread: number
  bidTick: PriceTick | null
  askTick: PriceTick | null
}
export interface MidPoint { timestamp: number; midTick: number }
export interface MakerFill {
  timestamp: number
  side: Side
  priceTick: PriceTick
  qty: Qty
  preTradeMid: number
}
export interface MarkoutPoint {
  horizonSec: number
  volume: number
  realizedHalfSpread: number | null
  adverseDrift: number | null
  markout: number | null
}
export interface MakerFrame extends Quotes {
  inventory: number
  cash: number
  spreadCapture: number
  inventoryDrag: number
  totalPnL: number
  totalPnLCurrency: number
}
export interface Lab2Frame extends MidPoint {
  eventCount: number
  naive: MakerFrame
  avellanedaStoikov: MakerFrame
  ofi: number
  cumulativeOfi: number
  vpin: number | null
}
export interface MakerResult {
  fills: MakerFill[]
  volumes: VolumeLedger
  markoutCurve: MarkoutPoint[]
  terminal: MakerFrame
  maxAbsInventory: number
  fillCount: number
  pnlStd: number // ticks / sqrt(s), population std of frame increments scaled by sqrt(fps)
  sharpe: number // 1 / sqrt(s), step Sharpe scaled by sqrt(fps), zero for zero variance
}
export interface Lab2Result extends Omit<FlowResult, 'events'> {
  frames: Lab2Frame[]
  tape: TapeEntry[]
  midPath: MidPoint[]
  naive: MakerResult
  avellanedaStoikov: MakerResult
  meanVpin: number | null
  peakVpin: number | null
}

export interface AlmgrenChrissParams {
  targetQty: Qty
  duration: number
  slices: number
  gammaPerm: number
  etaTemp: number
  halfSpread: number
  sigma: number
  riskAversion: number
}
export interface Lab3Config extends AlmgrenChrissParams {
  seed: number
  side: Side
  initialMidTick: number
  tickSize: number
  resilienceRate: number
  transientImpact: number // ticks/share, cross-slice resilience only. etaTemp includes own-slice impact.
  povRate: number
  baseMarketVolumePerSlice: number
  mcPaths?: number
}
export interface ExecutionPlan { holdings: number[]; trades: number[] }
export interface AlmgrenChrissSchedule extends ExecutionPlan {
  tau: number
  etaTilde: number
  holdingsExact: number[]
  tradesExact: number[]
  expectedISTicks: number
  varianceISTicks: number
}
export const EXECUTION_STRATEGIES = ['IMMEDIATE_SWEEP', 'TWAP', 'POV', 'ALMGREN_CHRISS'] as const
export type ExecutionStrategy = typeof EXECUTION_STRATEGIES[number]
export interface ExecutionSlice {
  timestamp: number
  qty: number
  remaining: number
  fundamental: number
  permanentMid: number
  transientBefore: number
  transientAfter: number
  executionPrice: number | null
}
export interface ISDistribution {
  meanBps: number
  stdBps: number
  p50Bps: number
  p95Bps: number
  histogram: { lowerBps: number; upperBps: number; count: number }[]
}
export interface ExecutionResult extends ExecutionPlan {
  slices: ExecutionSlice[]
  permanentCost: number
  temporaryAndSpreadCost: number
  transientCost: number // included in temporaryAndSpreadCost
  timingNoiseCost: number
  totalIS: number
  isBps: number
  isCurrency: number
  distribution: ISDistribution
}
export interface FrontierPoint {
  expectedISTicks: number
  stdISTicks: number
  expectedISBps: number
  stdISBps: number
}
export interface EfficientFrontier {
  points: (FrontierPoint & { riskAversion: number })[]
  markers: Record<ExecutionStrategy, FrontierPoint>
}
export interface Lab3Result {
  schedule: AlmgrenChrissSchedule
  frontier: EfficientFrontier
  priceIncrements: number[]
  marketVolumes: number[]
  strategies: Record<ExecutionStrategy, ExecutionResult>
}
