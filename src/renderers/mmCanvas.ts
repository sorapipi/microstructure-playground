import type { Lab2Frame, Lab2Result, ToxicBurst } from '../engine/types'
import { axes, color, extent, trace, type Plot } from './canvasKit'

type Value = (f: Lab2Frame) => number | null
type Series = [Value, string, boolean?]

export function mmCanvas(plot: Plot, result: Lab2Result, bursts: readonly ToxicBurst[]) {
  const { frames, endTime } = result
  const { ctx } = plot
  function panel(top: number, bottom: number, label: string, series: Series[], domain?: [number, number]) {
    const range = domain ?? extent(series.flatMap(([get]) => frames.map(get)), top > 20)
    const { x, y } = axes(plot, endTime, top, bottom, range, label, bottom === plot.height - 25)
    for (const { startTime, endTime: until } of bursts) {
      if (startTime >= endTime) continue
      ctx.fillStyle = '#f59e0b1c'
      ctx.fillRect(x(startTime), top, x(Math.min(until, endTime)) - x(startTime), bottom - top)
    }
    for (const [get, stroke, dash] of series) {
      trace(plot, frames, f => x(f.timestamp), f => {
        const value = get(f)
        return value === null ? null : y(value)
      }, stroke, dash, true)
    }
  }

  panel(16, 163, 'Quotes', [
    [f => f.avellanedaStoikov.bidTick, color.accent],
    [f => f.avellanedaStoikov.askTick, color.accent],
    [f => f.naive.bidTick, color.blue, true],
    [f => f.naive.askTick, color.blue, true],
    [f => f.midTick, color.ink],
  ])
  panel(192, 276, 'Inv.', [
    [f => f.avellanedaStoikov.inventory, color.accent], [f => f.naive.inventory, color.blue, true],
  ])
  for (const [i, key] of (['naive', 'avellanedaStoikov'] as const).entries()) {
    panel(306 + i * 122, 398 + i * 122, i ? 'A-S PnL' : 'Naive', [
      [f => f[key].spreadCapture, color.bid], [f => f[key].inventoryDrag, color.ask],
      [f => f[key].totalPnL, i ? color.accent : color.blue],
    ])
  }
  panel(551, 612, 'VPIN', [[f => f.vpin, color.amber]], [0, 1])
  const bound = Math.max(1, ...frames.map(f => Math.abs(f.ofi)))
  const { x, y } = axes(plot, endTime, 641, plot.height - 25, [-bound, bound], 'OFI', true)
  for (const f of frames) {
    ctx.fillStyle = f.ofi >= 0 ? color.bid : color.ask
    ctx.fillRect(x(f.timestamp), y(0), 1.5, y(f.ofi) - y(0))
  }
}

export function markoutCanvas(plot: Plot, result: Lab2Result) {
  const a = result.avellanedaStoikov.markoutCurve
  const b = result.naive.markoutCurve
  const values = [...a, ...b].map(p => p.markout)
  const { x, y } = axes(plot, a.at(-1)?.horizonSec ?? 10, 16, plot.height - 25, extent(values, true), 'Ticks', true)
  if (values.every(v => v === null)) {
    plot.ctx.fillStyle = color.muted
    plot.ctx.fillText('No eligible fills', plot.width / 2, plot.height / 2)
  }
  for (const curve of [b, a]) {
    trace(plot, curve, p => x(p.horizonSec), p => p.markout === null ? null : y(p.markout),
      curve === b ? color.blue : color.accent, curve === b, false, true)
  }
}
