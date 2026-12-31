import { EXECUTION_STRATEGIES as strategies, type ExecutionStrategy, type Lab3Config, type Lab3Result } from '../engine/types'
import { axes, color, dot, extent, grid, line, right, trace, type Plot } from './canvasKit'

export const style = {
  IMMEDIATE_SWEEP: { name: 'Immediate Sweep', short: 'Sweep', color: color.ask },
  TWAP: { name: 'TWAP', short: 'TWAP', color: color.blue },
  POV: { name: 'POV', short: 'POV', color: color.bid },
  ALMGREN_CHRISS: { name: 'Almgren–Chriss', short: 'A–C', color: color.accent },
}

export function inventory(plot: Plot, r: Lab3Result, c: Lab3Config) {
  const { x, y } = axes(plot, c.duration, 16, plot.height - 24, [0, c.targetQty], 'shares', true)
  for (const s of strategies) {
    const samples = r.strategies[s].holdings.map((qty, i) => ({ qty, t: Math.max(0, i - 1) * r.schedule.tau }))
    samples.push({ qty: 0, t: c.duration })
    trace(plot, samples, p => x(p.t), p => y(p.qty), style[s].color, s === 'ALMGREN_CHRISS', true)
  }
}

export function impactPath(plot: Plot, r: Lab3Result, c: Lab3Config, strategy: ExecutionStrategy) {
  const { slices } = r.strategies[strategy]
  const d = c.side === 'BUY' ? 1 : -1
  const tau = r.schedule.tau
  const mids = [{ timestamp: 0, fundamental: c.initialMidTick, permanentMid: c.initialMidTick }, ...slices]
  const permanent = [{ t: 0, price: c.initialMidTick }]
  const rebound = [{ t: 0, price: c.initialMidTick }]
  // Trade k executes before the noise increment. Show its post-trade book
  // recovering until the next slice, then apply the fundamental innovation.
  slices.forEach((f, i) => {
    const post = f.permanentMid - r.priceIncrements[i]
    permanent.push({ t: i * tau, price: post }, { t: f.timestamp, price: f.permanentMid })
    for (let j = 0; j <= 24; j++) {
      const dt = tau * j / 24
      rebound.push({ t: i * tau + dt, price: post + d * f.transientAfter * Math.exp(-c.resilienceRate * dt) })
    }
    rebound.push({ t: f.timestamp, price: f.permanentMid + d * f.transientAfter * Math.exp(-c.resilienceRate * tau) })
  })
  const domain = extent([...mids.map(m => m.fundamental), ...permanent.map(p => p.price),
    ...rebound.map(p => p.price), ...slices.map(f => f.executionPrice)])
  const { x, y } = axes(plot, c.duration, 16, plot.height - 24, domain, 'ticks', true)
  trace(plot, mids, m => x(m.timestamp), m => y(m.fundamental), color.ink, true, true)
  trace(plot, permanent, p => x(p.t), p => y(p.price), color.blue, false, true)
  trace(plot, rebound, p => x(p.t), p => y(p.price), color.bid)
  for (const f of slices) if (f.executionPrice !== null) {
    dot(plot.ctx, x(f.timestamp - tau), y(f.executionPrice), color.amber, 2.7)
  }
}

function frontier(plot: Plot, { points, markers }: Lab3Result['frontier']) {
  const { ctx, width, height } = plot
  const all = [...points, ...Object.values(markers)]
  const { x, y } = grid(plot, [0, Math.max(...all.map(p => p.stdISBps)) * 1.07],
    extent(all.map(p => p.expectedISBps)), 'Expected IS · bps', 'Std dev of IS · bps')
  // Smooth the sampled closed-form curve with tangent-continuous quadratic segments.
  ctx.beginPath()
  ctx.moveTo(x(points[0].stdISBps), y(points[0].expectedISBps))
  for (let i = 1; i < points.length; i++) {
    const a = points[i], b = points[i + 1] ?? a
    ctx.quadraticCurveTo(x(a.stdISBps), y(a.expectedISBps),
      x((a.stdISBps + b.stdISBps) / 2), y((a.expectedISBps + b.expectedISBps) / 2))
  }
  ctx.strokeStyle = color.ink
  ctx.lineWidth = 1.8
  ctx.stroke()
  const dots = strategies.map(s => ({ s, px: x(markers[s].stdISBps), py: y(markers[s].expectedISBps) }))
  const labels: { x: number; y: number; short: string; ink: string }[] = []
  for (const { s, px, py } of dots) {
    const { short, color: ink } = style[s]
    // Keep all labels readable even when zero risk makes A–C equal TWAP.
    const lx = px > width - right - 48 ? px - 26 : px + 26
    let ly = py
    const step = py > height / 2 ? -16 : 16
    while (labels.some(p => Math.abs(lx - p.x) < 40 && Math.abs(ly - p.y) < 15) ||
      dots.some(p => Math.abs(lx - p.px) < 23 && Math.abs(ly - p.py) < 12)) ly += step
    labels.push({ x: lx, y: ly, short, ink })
    line(ctx, px, py, lx, ly, ink)
    dot(ctx, px, py, ink, 4)
  }
  // Draw text last so a neighboring marker's leader cannot strike through it.
  for (const { x: lx, y: ly, short, ink } of labels) {
    ctx.fillStyle = '#ffffffec'
    ctx.fillRect(lx - 18, ly - 7, 36, 14)
    ctx.fillStyle = ink
    ctx.fillText(short, lx, ly + 3)
  }
}

export function riskChart(plot: Plot, r: Lab3Result, strategy: ExecutionStrategy) {
  const { ctx, width, height } = plot
  const sideBySide = width >= 610
  const panel = { ctx, width: sideBySide ? width / 2 - 8 : width, height: sideBySide ? height : height / 2 - 8 }
  frontier(panel, r.frontier)
  ctx.save()
  ctx.translate(sideBySide ? panel.width + 16 : 0, sideBySide ? 0 : panel.height + 16)
  const { histogram, p50Bps, p95Bps } = r.strategies[strategy].distribution
  const lo = histogram[0].lowerBps, hi = histogram.at(-1)!.upperBps
  const peak = Math.max(...histogram.map(b => b.count))
  const { x, y } = grid(panel, lo === hi ? [lo - 1, hi + 1] : [lo, hi], [0, Math.ceil(peak / 4) * 4],
    style[strategy].short + ' · MC paths', 'Realized IS · bps')
  ctx.fillStyle = style[strategy].color + 'aa'
  for (const b of histogram) {
    const w = hi === lo ? 12 : Math.max(1, x(b.upperBps) - x(b.lowerBps) - 2)
    ctx.fillRect(x((b.lowerBps + b.upperBps) / 2) - w / 2, y(b.count), w, y(0) - y(b.count))
  }
  ctx.setLineDash([3, 3])
  for (const v of [p50Bps, p95Bps]) line(ctx, x(v), 32, x(v), y(0), color.ink)
  ctx.restore()
}
