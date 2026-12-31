import { runLab1Cascade } from '../engine/lab1Cascade'
import { runLab2MarketMaking } from '../engine/marketMaker'
import { runLab3OptimalExecution } from '../engine/optimalExecution'
import { diagnoseObservations, runLab4Diagnostics } from '../engine/stylizedFacts'
import { parseMicrostructureCsv } from '../engine/csvReplay'
import type { DiagnosticSettings } from '../engine/types'

function replay({ csvText, maxRows, ...settings }: DiagnosticSettings & { csvText: string; maxRows?: number }) {
  const parsed = parseMicrostructureCsv(csvText, { maxRows })
  return { ...parsed, ...diagnoseObservations(parsed.observations, settings) }
}

const handlers = {
  lab1: runLab1Cascade, lab2: runLab2MarketMaking, lab3: runLab3OptimalExecution,
  lab4: runLab4Diagnostics, csvReplay: replay,
}
export type Kind = keyof typeof handlers
export type Input<K extends Kind> = Parameters<typeof handlers[K]>[0]
export type Output<K extends Kind> = ReturnType<typeof handlers[K]>
type Request = { [K in Kind]: { kind: K; config: Input<K>; requestId: number } }[Kind]
export type Response<K extends Kind> = { requestId: number; kind: K; computeMs: number } &
  ({ data: Output<K> } | { error: string })

function run(r: Request) {
  switch (r.kind) {
    case 'lab1': return handlers.lab1(r.config)
    case 'lab2': return handlers.lab2(r.config)
    case 'lab3': return handlers.lab3(r.config)
    case 'lab4': return handlers.lab4(r.config)
    case 'csvReplay': return handlers.csvReplay(r.config)
    default: throw new RangeError('Unknown simulation')
  }
}

self.onmessage = ({ data: request }: MessageEvent<Request>) => {
  const { requestId, kind } = request
  const start = performance.now()
  try {
    const data = run(request)
    self.postMessage({ requestId, kind, data, computeMs: performance.now() - start })
  } catch (e) {
    self.postMessage({ requestId, kind, error: e instanceof Error ? e.message : String(e),
      computeMs: performance.now() - start })
  }
}
