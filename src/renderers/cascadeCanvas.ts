import type { Lab1Result } from '../engine/types'
import { axes, color, extent, left, line, trace, type Plot } from './canvasKit'

export function cascadeCanvas(plot: Plot, result: Lab1Result) {
  const { frames, endTime, tape } = result
  const { ctx } = plot
  const mid = axes(plot, endTime, 17, 102, extent(frames.map(f => f.midPriceTick)), 'Mid')
  trace(plot, frames, f => mid.x(f.timestamp), f => f.midPriceTick === null ? null : mid.y(f.midPriceTick),
    color.ink, false, true)
  const spread = axes(plot, endTime, 128, 170, extent(frames.map(f => f.spreadTicks), true), 'Spread')
  trace(plot, frames, f => spread.x(f.timestamp), f => f.spreadTicks === null ? null : spread.y(f.spreadTicks),
    color.amber, false, true)
  const totals = frames.map(f => f.intensity.totals)
  const { x, y } = axes(plot, endTime, 197, 293, [0, Math.ceil(Math.max(...totals.map(t => t.totalIntensity)))], 'λ / s')
  for (const [key, fill] of [['totalIntensity', '#f8b964'], ['selfExcitation', '#8782ef'],
    ['background', '#bcd8f7']] as const) {
    ctx.beginPath()
    ctx.moveTo(left, y(0))
    frames.forEach((f, i) => {
      const t = totals[i]
      ctx.lineTo(x(f.timestamp), y(t[key] + (key === 'selfExcitation' ? t.background : 0)))
    })
    ctx.lineTo(x(endTime), y(0))
    ctx.fillStyle = fill
    ctx.fill()
  }
  const top = 318, bottom = plot.height - 25
  axes(plot, endTime, top, bottom, [0, 2], 'Flow', true)
  // Group the two sides of each event family in adjacent lanes.
  ctx.fillStyle = 'white'
  ctx.fillRect(0, top, left - 2, bottom - top + 8)
  ctx.fillStyle = color.muted
  ctx.textAlign = 'right'
  const step = (bottom - top) / 6
  ;['LO bid', 'LO ask', 'CX bid', 'CX ask', 'Buy', 'Sell'].forEach((name, i) =>
    ctx.fillText(name, left - 10, top + (i + 0.5) * step + 3))
  for (const event of tape) {
    const px = x(event.timestamp)
    const py = top + step * event.channel
    ctx.fillStyle = event.channel % 2 ? color.ask : color.bid
    ctx.fillRect(px, py + 1, 1.5, step - 2)
    if (event.shock) line(ctx, px, top - 4, px, bottom, color.amber, 2)
  }
}
