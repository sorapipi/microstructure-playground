import type { CascadeFrame, DepthLevel } from '../engine/types'
import { color, crisp, line, scale, type Plot } from './canvasKit'

export function depthCanvas({ ctx, width, height }: Plot, frame: CascadeFrame) {
  const { bids, asks, bestBid, bestAsk, queue } = frame
  const low = bids.at(-1)?.priceTick ?? bestAsk ?? 1
  const high = asks.at(-1)?.priceTick ?? bestBid ?? low
  const peak = Math.max(1, bids.at(-1)?.cumulativeQty ?? 0, asks.at(-1)?.cumulativeQty ?? 0)
  const top = 17, bottom = height - 28
  const x = scale(low - 0.7, high + 0.7, 44, width - 12)
  const y = scale(0, Math.ceil(peak / 4) * 4, bottom, top)
  ctx.textAlign = 'right'
  ctx.fillStyle = color.muted
  for (let i = 0; i <= 4; i++) {
    const qty = Math.ceil(peak / 4) * i
    line(ctx, 44, crisp(y(qty)), width - 12, crisp(y(qty)), color.grid)
    ctx.fillText(String(qty), 36, y(qty) + 3)
  }
  ctx.textAlign = 'center'
  const stride = Math.max(1, Math.ceil((high - low + 1) * 50 / (width - 56)))
  for (let tick = low; tick <= high; tick += stride) ctx.fillText(String(tick), x(tick), bottom + 18)
  if (bestBid && bestAsk) {
    ctx.fillStyle = '#eef0ff'
    ctx.fillRect(x(bestBid), top, x(bestAsk) - x(bestBid), bottom - top)
    for (const tick of [bestBid, bestAsk]) {
      ctx.setLineDash([3, 3])
      line(ctx, crisp(x(tick)), top, crisp(x(tick)), bottom, color.accent)
      ctx.setLineDash([])
    }
  }
  function ladder(levels: DepthLevel[], direction: number, stroke: string) {
    if (!levels.length) return
    ctx.beginPath()
    ctx.moveTo(x(levels[0].priceTick), bottom)
    for (const [i, level] of levels.entries()) {
      const py = y(level.cumulativeQty)
      ctx.lineTo(x(level.priceTick), py)
      ctx.lineTo(x(levels[i + 1]?.priceTick ?? level.priceTick + direction * 0.65), py)
    }
    ctx.lineWidth = 2
    ctx.strokeStyle = stroke
    ctx.stroke()
    ctx.lineTo(x(levels.at(-1)!.priceTick + direction * 0.65), bottom)
    const fill = ctx.createLinearGradient(0, top, 0, bottom)
    fill.addColorStop(0, stroke + '44')
    fill.addColorStop(1, stroke + '0a')
    ctx.fillStyle = fill
    ctx.fill()
  }
  ladder(bids, -1, color.bid)
  ladder(asks, 1, color.ask)
  const tracked = queue && (queue.side === 'BUY' ? bids : asks).find(l => l.priceTick === queue.priceTick)
  if (queue && tracked) {
    const px = x(queue.priceTick)
    const py = y(tracked.cumulativeQty - tracked.qty + queue.aheadQty)
    line(ctx, px, py, px, Math.max(12, py - 28), color.accent)
    ctx.beginPath()
    ctx.arc(px, py, 5, 0, Math.PI * 2)
    ctx.fillStyle = color.accent
    ctx.fill()
    ctx.strokeStyle = 'white'
    ctx.stroke()
    ctx.fillText('FIFO', px, Math.max(10, py - 32))
  }
}
