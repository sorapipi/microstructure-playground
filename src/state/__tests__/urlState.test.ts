import { describe, expect, it, vi } from 'vitest'
import { bookState, decodeUrlState, diagnosticState, encodeUrlState, executionState, makerState,
  maxShocks, type UrlState } from '../urlState'
import { csvRow, experimentCsv, experimentJson } from '../exportUtils'
import { LAB1_PRESETS, LAB2_DEFAULTS, LAB3_DEFAULTS, LAB4_DEFAULTS } from '../../engine/presets'
import { runLab1Cascade } from '../../engine/lab1Cascade'
import { runLab2MarketMaking } from '../../engine/marketMaker'
import { runLab3OptimalExecution } from '../../engine/optimalExecution'
import { runLab4Diagnostics } from '../../engine/stylizedFacts'

const raw = (json: string) => '#s=' + btoa(json).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
const fallback = (hash: string) => expect(decodeUrlState(hash)).toEqual(bookState())

describe('version 1 experiment links', () => {
  const states: UrlState[] = [
    { ...bookState(1), seed: -21, mu: 2.3, shocks: [
      { type: 'MARKET_SWEEP_SELL', timestamp: 1.125, qty: 60 },
      { type: 'MARKET_SWEEP_BUY', timestamp: 1.125, qty: 37 },
      { type: 'CANCEL_STORM_BID', timestamp: 0, count: 10 },
      { type: 'CANCEL_STORM_ASK', timestamp: 20, count: 8 },
    ] },
    { ...makerState(2), toxic: false, strength: 1.6, horizon: 'stationary' },
    { ...executionState(2), strategy: 'POV', params: { ...executionState(2).params, riskAversion: 0 } },
    { ...diagnosticState(1), maxLag: 100, ofiBinSec: 2.5 },
    { ...diagnosticState(), source: 'local' },
    { ...diagnosticState(1), source: 'poisson_calm' },
    ...[0, 1, 2, 3].map(bookState), ...[0, 1, 2].map(makerState), ...[0, 1, 2].map(executionState),
  ]
  it.each(states)('round trips Lab $lab preset $preset', state => {
    const hash = encodeUrlState(state)
    expect(hash).toMatch(/^#s=[A-Za-z0-9_-]+$/)
    expect(decodeUrlState(hash)).toEqual(state)
    expect(encodeUrlState(decodeUrlState(hash))).toBe(hash)
  })

  it('rejects every truncated prefix, invalid alphabet, extra padding and malformed JSON', () => {
    const hash = encodeUrlState(states[0])
    for (let i = 0; i < hash.length; i++) fallback(hash.slice(0, i))
    for (const s of ['', '#', '#s=', '#s=A', 's=abcd', '#s=%', hash + '=', hash + '&other=1',
      hash + '\n', hash + '#', '#s=' + 'A'.repeat(33000), raw('NaN'), raw('null'), raw('[]'),
      raw('{"lab":'), raw('true'), raw('123'), raw('{}'), raw(JSON.stringify(makerState()).replace('173', '1e999'))]) fallback(s)
  })

  it('rejects invalid common fields and unknown data instead of merging into defaults', () => {
    for (const s of states) {
      for (const patch of [{ v: 0 }, { v: '1' }, { lab: 5 }, { lab: '1' }, { lab: -1 }, { preset: 99 },
        { preset: -1 }, { preset: 1.5 }, { preset: '0' }, { seed: 0.1 }, { seed: '1' }, { seed: null },
        { seed: 2 ** 53 }, { seed: NaN }, { extra: {} }, { csvText: 'private' }]) {
        fallback(raw(JSON.stringify({ ...s, ...patch })))
      }
      for (const key of Object.keys(s)) fallback(raw(JSON.stringify({ ...s, [key]: undefined })))
    }
    expect(() => encodeUrlState({ ...diagnosticState(), csvText: 'secret' } as UrlState)).toThrow()
  })

  it('checks the shock discriminant, time, payload and bounds', () => {
    const sweep = { type: 'MARKET_SWEEP_BUY', qty: 1, timestamp: 0 }
    for (const shocks of [null, {}, [null], ['buy'], [{ ...sweep, type: 'other' }], [{ ...sweep, timestamp: -1 }],
      [{ ...sweep, timestamp: 21 }], [{ ...sweep, timestamp: '0' }], [{ ...sweep, qty: 0 }],
      [{ ...sweep, qty: 1.5 }], [{ ...sweep, count: 1 }], [{ ...sweep, type: 'CANCEL_STORM_BID' }],
      [{ type: 'CANCEL_STORM_ASK', timestamp: 1, count: 1e8 }], Array(maxShocks + 1).fill(sweep)]) {
      fallback(raw(JSON.stringify({ ...bookState(2), shocks })))
    }
  })

  it('rejects bad slider domains, invalid enum values, nonconvex schedules and nested payloads', () => {
    const reject = (s: object, patches: object[]) => {
      for (const patch of patches) fallback(raw(JSON.stringify({ ...s, ...patch })))
    }
    reject(bookState(1), [{ mu: 0 }, { coupling: -1 }, { beta: 15 }, { lotSize: 0.1 }])
    reject(makerState(), [{ toxic: 1 }, { strength: 3 }, { kappa: 0 }, { riskAversion: 1 }, { horizon: 'long' },
      { maxInventory: 1000 }, { halfSpreadTicks: 0 }, { volatility: -1 }])
    const e = executionState()
    reject(e, [{ strategy: 'bad' }, { params: null }, ...[{ side: 'BID' }, { slices: 0 }, { targetQty: 1e9 },
      { sigma: 0 }, { gammaPerm: 0.002, etaTemp: 0.002 }, { etaTemp: 0 }, { riskAversion: 1e-9 },
      { riskAversion: 1 }, { povRate: 1 }, { resilienceRate: -1 }, { transientImpact: -1 }, { mcPaths: 1e8 },
    ].map(p => ({ params: { ...e.params, ...p } }))])
    reject(diagnosticState(), [{ duration: 1e9 }, { maxLag: 1.2 }, { ofiBinSec: 0 },
      { returnBinSec: 0.001 }, { source: 'https://example.org' }])
  })

})

describe('experiment downloads', () => {
  it('escapes RFC 4180 fields and terminates records with CRLF', () => {
    expect(csvRow([1, null, 'a,b', 'x"y', 'a\r\nb'])).toBe('1,,"a,b","x""y","a\r\nb"\r\n')
  })

  it('includes every event, both makers per frame and all four schedules', async () => {
    const config = LAB1_PRESETS[0].config
    const book = runLab1Cascade(config)
    const maker = runLab2MarketMaking(LAB2_DEFAULTS)
    const execution = runLab3OptimalExecution(LAB3_DEFAULTS)
    const events = await experimentCsv({ lab: 1, config, result: book }).text()
    const frames = await experimentCsv({ lab: 2, config: LAB2_DEFAULTS, result: maker }).text()
    const slices = await experimentCsv({ lab: 3, config: LAB3_DEFAULTS, result: execution }).text()
    expect(events.trim().split('\r\n')).toHaveLength(1 + book.tape.length)
    expect(frames.trim().split('\r\n')).toHaveLength(1 + maker.frames.length * 2)
    expect(slices.trim().split('\r\n')).toHaveLength(1 + LAB3_DEFAULTS.slices * 4)
    expect(slices.split('\r\n')[1]).toMatch(/^IMMEDIATE_SWEEP,0,2,10000,0,/)
  })

  it('exports four diagnostic series and reproduces a replay using JSON observations', async () => {
    const result = runLab4Diagnostics(LAB4_DEFAULTS)
    const config = { ...LAB4_DEFAULTS, observations: result.observations }
    const snapshot = { lab: 4, config, result } as const
    const csv = await experimentCsv(snapshot).text()
    for (const key of ['lag_rho', 'z_ccdf', 'ofi_deltaP', 'exp_empirical_seconds']) {
      expect(csv).toContain('\r\n' + key + ',')
    }
    const state = { ...diagnosticState(), source: 'local' } as const
    const json = JSON.parse(await experimentJson(state, snapshot).text())
    expect(json).toMatchObject({ version: 1, lab: 4, seed: state.seed, preset: 0, state })
    expect(json.metrics).toEqual(runLab4Diagnostics(json.config))
    expect(atob(encodeUrlState(state).slice(3))).not.toContain('observations')
  })
})

describe('Worker failure during debounce', () => {
  it.each(['error', 'messageerror'] as const)('replaces a broken worker after stale %s', async event => {
    // Minimal hook harness: preserve refs and replay the config effect on edits.
    const refs: { current: unknown }[] = []
    let index = 0
    let status = ''
    const effects: (() => () => void)[] = []
    const ports: Port[] = []
    class Port {
      constructor() { ports.push(this) }
      terminate = vi.fn()
      postMessage = vi.fn()
      onerror!: (e: { message: string }) => void
      // Chromium has no Worker.onmessageerror attribute. Only listeners receive it.
      unreadable!: () => void
      addEventListener(type: string, fn: () => void) { if (type === 'messageerror') this.unreadable = fn }
      onmessage!: (e: unknown) => void
    }
    vi.resetModules()
    vi.useFakeTimers()
    vi.stubGlobal('window', globalThis)
    vi.stubGlobal('Worker', Port)
    vi.doMock('react', () => ({
      useRef: (value: unknown) => refs[index++] ??= { current: value },
      useLayoutEffect: (fn: () => () => void) => effects.push(fn),
      useState: () => [null, (next: { status: string }) => { status = next.status }],
    }))
    try {
      const { useWorkerSim } = await import('../useWorkerSim')
      useWorkerSim('lab4', LAB4_DEFAULTS)
      const unmount = effects[0]()
      const cleanup = effects[1]()
      vi.advanceTimersByTime(45)
      cleanup()
      index = 0
      useWorkerSim('lab4', { ...LAB4_DEFAULTS, seed: 4 })
      const stop = effects[3]()
      vi.advanceTimersByTime(20)
      if (event === 'error') ports[0].onerror({ message: 'failure' })
      else ports[0].unreadable()
      expect(ports[0].terminate).toHaveBeenCalledOnce()
      expect(status).not.toBe('error')
      vi.advanceTimersByTime(25)
      expect(ports).toHaveLength(2)
      const request = ports[1].postMessage.mock.calls[0][0]
      ports[1].onmessage({ data: { ...request, data: {}, computeMs: 1 } })
      expect(status).toBe('ready')
      stop()
      unmount()
    } finally {
      vi.doUnmock('react')
      vi.resetModules()
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  })
})
