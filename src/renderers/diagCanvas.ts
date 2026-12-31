import type { Output } from '../worker/simulation.worker'
import { color, dot, extent, grid, left, line, right, trace, type Plot } from './canvasKit'

type Result = Output<'lab4'>

function empty({ ctx, width, height }: Plot, reason: string) {
  ctx.fillStyle = color.muted
  ctx.textAlign = 'center'
  ctx.fillText(reason, width / 2, height / 2, width - 12)
}

export function acfChart(plot: Plot, signs: Result['signs']) {
  if (!signs) return empty(plot, 'Need ≥ 3 trades with both signs')
  const { ctx, width } = plot
  const { acf, confidenceBand: band } = signs
  const domain = extent([...acf.map(p => p.rho), band, -band])
  const n = acf.length
  const { x, y } = grid(plot, [0, n + 1], domain, 'Autocorrelation', 'Trade lag', undefined, 0)
  const w = Math.min(16, (width - left - right) / (n + 1) * 0.68)
  ctx.fillStyle = '#e7e9ff'
  ctx.fillRect(left, y(band), width - right - left, y(-band) - y(band))
  for (const v of [-band, band]) line(ctx, left, y(v), width - right, y(v), color.pale)
  line(ctx, left, y(0), width - right, y(0), color.muted)
  for (const { lag, rho } of acf) {
    ctx.fillStyle = rho >= 0 ? color.accent : color.ask
    ctx.fillRect(x(lag) - w / 2, y(0), w, y(rho) - y(0))
  }
  ctx.fillStyle = color.muted
  const step = Math.max(1, Math.ceil(n * 38 / (width - left - right)))
  for (let i = 1; i <= n; i += step) ctx.fillText(String(i), x(i), plot.height - 23)
}

export function tailChart(plot: Plot, { ccdf, count }: Result['returns']) {
  if (!ccdf.length) return empty(plot, 'Need variation in binned returns')
  // Resolve empirical tails down to one observation. Clip the Gaussian
  // below the plotting floor instead of flattening all observed variation.
  const floor = count <= 10000 ? -4 : -8
  const { x, y } = grid(plot, [0, 8], [floor, 0], 'P(|Z| > z) · log scale', 'z · standard deviations',
    v => v === 0 ? '1' : '1e' + v)
  plot.ctx.save()
  plot.ctx.beginPath()
  plot.ctx.rect(x(0) - 2, y(0) - 2, x(8) - x(0) + 4, y(floor) - y(0) + 2)
  plot.ctx.clip()
  trace(plot, ccdf, p => x(p.z), p => y(Math.log10(p.gaussianCcdf)), color.muted, true)
  plot.ctx.restore()
  trace(plot, ccdf, p => x(p.z), p => p.empiricalCcdf > 0 ? y(Math.log10(p.empiricalCcdf)) : null,
    color.accent, false, false, true)
}

export function kyleChart(plot: Plot, impact: Result['impact']) {
  if (!impact) return empty(plot, 'Need ≥ 3 bins and variation in OFI')
  const { slope, intercept, scatter } = impact
  const xd = extent(scatter.map(p => p.ofi), true)
  const predict = (v: number) => intercept + slope * v
  const yd = extent(scatter.map(p => p.deltaP).concat(xd.map(predict)), true)
  const { x, y } = grid(plot, xd, yd, 'ΔP · midprice', 'Order flow imbalance')
  // Duplicate observations can pile up at (0,0) in long, quiet CSV intervals.
  const occupied = new Set<number>()
  for (const p of scatter) {
    const px = x(p.ofi), py = y(p.deltaP)
    const key = Math.round(px) + Math.round(py) * Math.ceil(plot.width)
    if (occupied.has(key)) continue
    occupied.add(key)
    dot(plot.ctx, px, py, '#0284c78c', 2.5)
  }
  line(plot.ctx, x(xd[0]), y(predict(xd[0])), x(xd[1]), y(predict(xd[1])), color.accent, 2)
}

export function qqChart(plot: Plot, { qq }: Result['arrivals']) {
  if (!qq.length) return empty(plot, 'Need positive inter-arrival gaps')
  const hi = Math.max(...qq.flatMap(p => [p.empirical, p.theoretical])) * 1.04
  const { x, y } = grid(plot, [0, hi], [0, hi], 'Observed gap · s', 'Exponential quantile · s')
  plot.ctx.setLineDash([5, 3])
  line(plot.ctx, x(0), y(0), x(hi), y(hi), color.muted, 1.5)
  for (const p of qq) dot(plot.ctx, x(p.theoretical), y(p.empirical), '#059669b8', 2.4)
}
