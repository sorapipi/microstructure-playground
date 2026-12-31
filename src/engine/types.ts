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

export interface Lab2Config { seed: number; riskAversion: number; volatility: number }
export interface Lab3Config { seed: number; targetQty: Qty; duration: number }
export interface Lab4Config { seed: number; duration: number }
