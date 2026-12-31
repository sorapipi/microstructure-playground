import type { Playback } from '../state/useWorkerSim'

export const color = {
  ink: '#181d31', muted: '#68738a', grid: '#e9edf4', accent: '#4f46e5', bid: '#059669',
  ask: '#dc2626', amber: '#d97706', blue: '#0284c7', pale: '#c7d2fe', violet: '#9333ea',
}
export type Plot = { ctx: CanvasRenderingContext2D; width: number; height: number }
type Paint = (plot: Plot, time: number) => void
export const left = 60, right = 20
export const crisp = (v: number) => Math.floor(v) + 0.5
export const scale = (lo: number, hi: number, a: number, b: number) =>
  (x: number) => a + (x - lo) / (hi - lo || 1) * (b - a)

export function line(ctx: Plot['ctx'], x: number, y: number, x2: number, y2: number, stroke: string, width = 1) {
  ctx.beginPath()
  ctx.strokeStyle = stroke
  ctx.lineWidth = width
  ctx.moveTo(x, y)
  ctx.lineTo(x2, y2)
  ctx.stroke()
}

function surface(canvas: HTMLCanvasElement, width: number, height: number, dpr: number): Plot {
  canvas.width = Math.round(width * dpr)
  canvas.height = Math.round(height * dpr)
  const ctx = canvas.getContext('2d')!
  ctx.scale(canvas.width / width, canvas.height / height)
  ctx.font = '10px "JetBrains Mono Variable", monospace'
  ctx.lineJoin = 'round'
  return { ctx, width, height }
}

// Repaint at print resolution even when the screen is only 1×.
export const printPlots = new WeakMap<HTMLCanvasElement, (target: Plot) => void>()

// Time charts blit an immutable layer. Only the depth book and cursor
// need dynamic paths. CSS owns the layout dimensions, including on resize.
export function mountCanvas(canvas: HTMLCanvasElement, clock: Playback, paint: Paint, timeline: boolean, live: boolean) {
  const cache = document.createElement('canvas')
  let plot: Plot
  let disposed = false
  let dprQuery: MediaQueryList
  function cursor({ ctx, width, height }: Plot) {
    const x = crisp(scale(0, clock.end, left, width - right)(clock.time))
    line(ctx, x, 5, x, height - 21, color.accent, 1.3)
    ctx.fillStyle = color.accent
    ctx.beginPath()
    ctx.arc(x, 5, 3, 0, Math.PI * 2)
    ctx.fill()
  }
  printPlots.set(canvas, target => {
    paint(target, clock.time)
    if (timeline) cursor(target)
  })
  function draw() {
    if (!plot || disposed) return
    const { ctx, width, height } = plot
    ctx.save()
    ctx.clearRect(0, 0, width, height)
    if (timeline) {
      ctx.drawImage(cache, 0, 0, width, height)
      cursor(plot)
    } else paint(plot, clock.time)
    ctx.restore()
  }
  function resize() {
    if (disposed) return
    const { width, height } = canvas.getBoundingClientRect()
    if (!width || !height) return
    const dpr = window.devicePixelRatio || 1
    plot = surface(canvas, width, height, dpr)
    if (timeline) paint(surface(cache, width, height, dpr), 0)
    dprQuery?.removeEventListener('change', resize)
    dprQuery = matchMedia('(resolution: ' + dpr + 'dppx)')
    dprQuery.addEventListener('change', resize)
    draw()
  }
  function scrub(e: PointerEvent) {
    if (!canvas.hasPointerCapture(e.pointerId)) return
    const rect = canvas.getBoundingClientRect()
    clock.seek(scale(left, rect.width - right, 0, clock.end)(e.clientX - rect.left))
  }
  function start(e: PointerEvent) {
    if (e.button !== 0) return
    canvas.setPointerCapture(e.pointerId)
    clock.pause()
    scrub(e)
  }
  if (timeline) {
    canvas.addEventListener('pointerdown', start)
    canvas.addEventListener('pointermove', scrub)
  }
  resize()
  const observer = new ResizeObserver(resize)
  observer.observe(canvas)
  void document.fonts.ready.then(resize)
  const unsubscribe = live ? clock.subscribeDraw(draw) : undefined
  return () => {
    disposed = true
    printPlots.delete(canvas)
    observer.disconnect()
    unsubscribe?.()
    dprQuery?.removeEventListener('change', resize)
    canvas.removeEventListener('pointerdown', start)
    canvas.removeEventListener('pointermove', scrub)
  }
}

export function extent(values: (number | null)[], zero = false): [number, number] {
  let lo = zero ? 0 : Infinity, hi = zero ? 0 : -Infinity
  for (const x of values) if (x !== null) { lo = Math.min(lo, x); hi = Math.max(hi, x) }
  if (!Number.isFinite(lo)) return [0, 1]
  if (hi === lo) return [lo - 1, hi + 1]
  const pad = (hi - lo) * 0.08
  return [lo === 0 ? 0 : lo - pad, hi + pad]
}

export function axes(plot: Plot, end: number, top: number, bottom: number,
  domain: [number, number], label: string, times = false) {
  const { ctx, width } = plot
  const x = scale(0, end, left, width - right)
  const y = scale(...domain, bottom, top)
  ctx.fillStyle = color.muted
  ctx.textAlign = 'right'
  ctx.fillText(label, left - 10, top - 5)
  const rows = bottom - top > 85 ? 4 : 2
  for (let i = 0; i <= rows; i++) {
    const py = crisp(top + i / rows * (bottom - top))
    line(ctx, left, py, width - right, py, color.grid)
    const v = domain[1] - i / rows * (domain[1] - domain[0])
    if (i) ctx.fillText(String(+v.toFixed(domain[1] - domain[0] <= 3 ? 2 : 1)), left - 10, py + 3)
  }
  if (domain[0] < 0 && domain[1] > 0) line(ctx, left, crisp(y(0)), width - right, crisp(y(0)), '#cbd1de')
  ctx.textAlign = 'center'
  const columns = Math.max(2, Math.min(10, Math.floor((width - left - right) / 65)))
  for (let i = 0; i <= columns; i++) {
    const t = end * i / columns
    line(ctx, crisp(x(t)), top, crisp(x(t)), bottom, color.grid)
    if (times) ctx.fillText(+t.toFixed(2) + 's', x(t), bottom + 17)
  }
  return { x, y }
}

export function trace<T>(plot: Plot, items: T[], x: (item: T) => number,
  y: (item: T) => number | null, stroke: string, dashed = false, stepped = false, dots = false) {
  const { ctx } = plot
  ctx.strokeStyle = ctx.fillStyle = stroke
  ctx.setLineDash(dashed ? [4, 3] : [])
  ctx.lineWidth = 1.65
  ctx.beginPath()
  let last: number | null = null
  for (const item of items) {
    const py = y(item)
    if (py !== null) {
      const px = x(item)
      if (last === null) ctx.moveTo(px, py)
      else {
        if (stepped) ctx.lineTo(px, last)
        ctx.lineTo(px, py)
      }
      if (dots) ctx.fillRect(px - 2, py - 2, 4, 4)
    }
    last = py
  }
  ctx.stroke()
  ctx.setLineDash([])
}


export const tick = (n: number) => Math.abs(n) < 1e-12 ? '0' : String(+n.toPrecision(3))

// Cartesian axes for non-time series. Values may already be in log space.
export function grid({ ctx, width, height }: Plot, xd: [number, number], yd: [number, number],
  title: string, xlabel: string, formatY = tick, columns = 4) {
  const x = scale(...xd, left, width - right)
  const y = scale(...yd, height - 39, 32)
  ctx.textAlign = 'left'
  ctx.fillStyle = color.ink
  ctx.fillText(title, 6, 14)
  ctx.fillStyle = color.muted
  ctx.textAlign = 'right'
  for (let i = 0; i <= 4; i++) {
    const v = yd[0] + i / 4 * (yd[1] - yd[0])
    line(ctx, left, crisp(y(v)), width - right, crisp(y(v)), color.grid)
    ctx.fillText(formatY(v), left - 8, y(v) + 3, left - 10)
  }
  ctx.textAlign = 'center'
  const n = width < 345 ? Math.min(columns, 2) : columns
  for (let i = 0; n > 0 && i <= n; i++) {
    const v = xd[0] + i / n * (xd[1] - xd[0])
    line(ctx, crisp(x(v)), 32, crisp(x(v)), height - 39, color.grid)
    ctx.fillText(tick(v), x(v), height - 23, Math.min(39, (width - left - right) / n - 2))
  }
  ctx.fillText(xlabel, (width + left - right) / 2, height - 5)
  return { x, y }
}

export function dot(ctx: Plot['ctx'], x: number, y: number, fill: string, r = 2) {
  ctx.fillStyle = fill
  ctx.beginPath()
  ctx.arc(x, y, r, 0, Math.PI * 2)
  ctx.fill()
}
