import { EXECUTION_STRATEGIES, type Lab1Config, type Lab2Config, type Lab3Config, type Lab4Config } from '../engine/types'
import type { Output } from '../worker/simulation.worker'
import { color, printPlots } from '../renderers/canvasKit'
import type { UrlState } from './urlState'

export type Snapshot =
  | { lab: 1; config: Lab1Config; result: Output<'lab1'> }
  | { lab: 2; config: Lab2Config; result: Output<'lab2'> }
  | { lab: 3; config: Lab3Config; result: Output<'lab3'> }
  | { lab: 4; config: Lab4Config; result: Output<'lab4'> | Output<'csvReplay'> }

export function download(blob: Blob, filename: string) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = filename
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(link.href), 30000)
}

export function csvRow(fields: unknown[]) {
  return fields.map(value => {
    const s = value == null ? '' : String(value)
    return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s
  }).join(',') + '\r\n'
}

function* rows(s: Snapshot): Generator<unknown[]> {
  switch (s.lab) {
    case 1:
      yield ['timestamp', 'type', 'action', 'side', 'qty', 'priceTick', 'filledQty', 'shock', 'detail']
      for (const e of s.result.tape) {
        const order = 'order' in e ? e.order : null
        yield [e.timestamp, e.type, e.action, order?.side, order?.qty, order && 'priceTick' in order ? order.priceTick : null,
          'result' in e ? e.result.filledQty : null, e.shock?.type, JSON.stringify(e)]
      }
      break
    case 2:
      yield ['timestamp', 'midTick', 'ofi', 'vpin', 'maker', 'bid', 'ask', 'inventory', 'spreadCapture', 'inventoryDrag', 'totalPnL']
      for (const f of s.result.frames) for (const name of ['naive', 'avellanedaStoikov'] as const) {
        const m = f[name]
        yield [f.timestamp, f.midTick, f.ofi, f.vpin, name, m.bidTick, m.askTick, m.inventory, m.spreadCapture, m.inventoryDrag, m.totalPnL]
      }
      break
    case 3:
      yield ['strategy', 'sliceOpenSec', 'sliceCloseSec', 'qty', 'remaining', 'fundamental', 'permanentMid', 'transientBefore', 'transientAfter', 'executionPrice']
      for (const name of EXECUTION_STRATEGIES) for (const f of s.result.strategies[name].slices) {
        yield [name, f.timestamp - s.result.schedule.tau, f.timestamp, f.qty, f.remaining, f.fundamental,
          f.permanentMid, f.transientBefore, f.transientAfter, f.executionPrice]
      }
      break
    case 4: {
      const { signs, returns, arrivals, impact } = s.result
      yield ['series', 'x', 'y', 'reference']
      for (const p of signs?.acf ?? []) yield ['lag_rho', p.lag, p.rho, signs?.confidenceBand]
      for (const p of returns.ccdf) yield ['z_ccdf', p.z, p.empiricalCcdf, p.gaussianCcdf]
      if (impact) for (const p of impact.scatter) yield ['ofi_deltaP', p.ofi, p.deltaP, impact.intercept + impact.slope * p.ofi]
      for (const p of arrivals.qq) yield ['exp_empirical_seconds', p.theoretical, p.empirical, p.theoretical]
      break
    }
  }
}

export function experimentCsv(snapshot: Snapshot) {
  const chunks: string[] = []
  let chunk = ''
  for (const row of rows(snapshot)) {
    chunk += csvRow(row)
    if (chunk.length >= 65536) { chunks.push(chunk); chunk = '' }
  }
  return new Blob([...chunks, chunk], { type: 'text/csv;charset=utf-8' })
}

function png(title: string, subtitle: string) {
  const charts = Array.from(document.querySelectorAll<HTMLCanvasElement>('main canvas'))
    .filter(c => c.clientWidth && c.clientHeight && printPlots.has(c))
  if (!charts.length) throw new Error('No charts available')
  const width = Math.min(1300, Math.max(740, ...charts.map(c => c.clientWidth)))
  const paper = document.createElement('canvas')
  paper.width = 2 * (width + 80)
  paper.height = 2 * (110 + charts.reduce((h, c) => h + c.clientHeight + 92, 0))
  const ctx = paper.getContext('2d')!
  ctx.fillStyle = 'white'
  ctx.fillRect(0, 0, paper.width, paper.height)
  ctx.scale(2, 2)
  ctx.translate(40, 0)
  ctx.fillStyle = color.accent
  ctx.font = 'bold 12px sans-serif'
  ctx.fillText('MICROSTRUCTURE PLAYGROUND', 0, 29)
  ctx.fillStyle = color.ink
  ctx.font = 'bold 24px sans-serif'
  ctx.fillText(title, 0, 61)
  ctx.fillStyle = color.muted
  ctx.font = '14px sans-serif'
  ctx.fillText(subtitle, 0, 86, width)
  ctx.translate(0, 110)
  for (const canvas of charts) {
    const card = canvas.closest('.plot')
    ctx.fillStyle = color.grid
    ctx.fillRect(0, 0, width, 1)
    ctx.fillStyle = color.ink
    ctx.font = 'bold 16px sans-serif'
    ctx.fillText(card?.querySelector('h2')?.textContent || canvas.ariaLabel || '', 0, 28, width)
    ctx.font = '12px sans-serif'
    let x = 0
    for (const item of card?.querySelectorAll<HTMLElement>('.legend span') ?? []) {
      ctx.fillStyle = item.querySelector('i')!.style.background
      ctx.fillRect(x, 42, 9, 9)
      ctx.fillStyle = color.muted
      ctx.fillText(item.innerText, x + 14, 51)
      x += ctx.measureText(item.innerText).width + 30
    }
    if (!x) ctx.fillText(canvas.ariaLabel || '', 0, 51, width)
    ctx.translate(0, 62)
    ctx.save()
    ctx.font = '10px "JetBrains Mono Variable", monospace'
    ctx.lineJoin = 'round'
    printPlots.get(canvas)!({ ctx, width, height: canvas.clientHeight })
    ctx.restore()
    ctx.translate(0, canvas.clientHeight + 30)
  }
  return new Promise<Blob>((resolve, reject) =>
    paper.toBlob(blob => blob ? resolve(blob) : reject(new Error('PNG encoding failed')), 'image/png'))
}

export function experimentJson(state: UrlState, snapshot: Snapshot) {
  const { lab, preset, seed } = state
  return new Blob([JSON.stringify({ version: 1, lab, preset, seed, state,
    config: snapshot.config, metrics: snapshot.result })], { type: 'application/json' })
}

export async function exportExperiment(format: 'PNG' | 'CSV' | 'JSON', state: UrlState, snapshot: Snapshot,
  title: string, preset: string) {
  const { lab, seed } = state
  const label = state.lab === 4 && state.source !== 'simulation' ? 'CSV replay · ' + state.source : preset
  const subtitle = label + '  /  Seed ' + seed + (state.lab === 3 ? '  /  ' + state.strategy.replaceAll('_', ' ') : '')
  const blob = format === 'PNG' ? await png(title, subtitle) :
    format === 'CSV' ? experimentCsv(snapshot) : experimentJson(state, snapshot)
  download(blob, 'microstructure-lab' + lab + '-' + seed + '.' + format.toLowerCase())
}
