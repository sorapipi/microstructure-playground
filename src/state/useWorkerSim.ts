import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Input, Kind, Output, Response } from '../worker/simulation.worker'

type State<K extends Kind> = {
  data: Output<K> | null
  status: 'idle' | 'computing' | 'ready' | 'error'
  error: string | null
  computeMs: number
}
let sequence = 0

// Config is immutable and stable between edits. Invalidate synchronously on
// commit, including during the short coalescing window for slider movement.
export function useWorkerSim<K extends Kind>(kind: K, config: Input<K>) {
  const [state, setState] = useState<State<K>>({ data: null, status: 'idle', error: null, computeMs: 0 })
  const worker = useRef<Worker | null>(null)
  const active = useRef(0)
  const unreadable = useRef(() => {})
  useLayoutEffect(() => () => {
    worker.current?.terminate()
    worker.current = null
  }, [])
  useLayoutEffect(() => {
    const requestId = active.current = ++sequence
    setState(s => ({ ...s, status: 'computing', error: null }))
    const fail = (error: string, failed = worker.current) => {
      failed?.terminate()
      if (worker.current === failed) worker.current = null
      if (active.current !== requestId) return
      setState({ data: null, error, status: 'error', computeMs: 0 })
    }
    const timer = window.setTimeout(() => {
      try {
        let port = worker.current
        if (!port) {
          port = worker.current = new Worker(new URL('../worker/simulation.worker.ts', import.meta.url), { type: 'module' })
          // Chromium has no onmessageerror attribute on Worker. Listen once per instance.
          port.addEventListener('messageerror', () => unreadable.current())
        }
        port.onerror = e => fail(e.message || 'Worker failed to load', port)
        unreadable.current = () => fail('Unreadable worker reply', port)
        port.onmessage = ({ data: reply }: MessageEvent<Response<K>>) => {
          if (reply.requestId !== active.current || reply.kind !== kind) return
          const { computeMs } = reply
          if ('error' in reply) setState({ data: null, error: reply.error, status: 'error', computeMs })
          else setState({ data: reply.data, status: 'ready', error: null, computeMs })
        }
        port.postMessage({ requestId, kind, config })
      } catch (e) { fail(String(e)) }
    }, 45)
    return () => {
      active.current = 0
      window.clearTimeout(timer)
    }
  }, [kind, config])
  return state
}

type Listener = () => void
export class Playback {
  time = 0
  end = 0
  playing = false
  speed = 1
  fps = 0
  private intervalStart = 0
  private nextDraw = 0
  private frameCount = 0
  private frame = 0
  private previous = 0
  private lastHud = 0
  private version = 0
  private draws = new Set<Listener>()
  private hud = new Set<Listener>()
  subscribe = (fn: Listener) => { this.hud.add(fn); return () => { this.hud.delete(fn) } }
  subscribeDraw(fn: Listener) { this.draws.add(fn); return () => { this.draws.delete(fn) } }
  snapshot = () => this.version
  private notify(force = true) {
    for (const draw of this.draws) draw()
    const now = performance.now()
    if (force || now - this.lastHud >= 100) {
      this.lastHud = now
      this.version++
      for (const update of this.hud) update()
    }
  }
  private tick = (now: number) => {
    // Keep a fixed drawing cadence on high-refresh displays. Advance by
    // real elapsed time and skip missed deadlines instead of replaying them.
    if (now + 0.5 < this.nextDraw) {
      this.frame = requestAnimationFrame(this.tick)
      return
    }
    const period = 1000 / 60
    this.nextDraw += (1 + Math.floor(Math.max(0, now - this.nextDraw) / period)) * period
    this.frameCount++
    if (now - this.intervalStart >= 1000) {
      this.fps = Math.round(1000 * this.frameCount / (now - this.intervalStart))
      this.frameCount = 0
      this.intervalStart = now
    }
    this.time = Math.min(this.end, this.time + Math.max(0, now - this.previous) * this.speed / 1000)
    this.previous = now
    if (this.time >= this.end) this.playing = false
    else this.frame = requestAnimationFrame(this.tick)
    this.notify(!this.playing)
  }
  pause() {
    cancelAnimationFrame(this.frame)
    this.playing = false
    this.notify()
  }
  toggle() {
    if (this.playing) return this.pause()
    if (this.time >= this.end) this.time = 0
    this.previous = performance.now()
    this.nextDraw = this.previous + 1000 / 60
    this.intervalStart = this.previous
    this.frameCount = this.fps = 0
    this.playing = true
    this.frame = requestAnimationFrame(this.tick)
    this.notify()
  }
  seek(time: number) {
    this.time = Math.max(0, Math.min(this.end, time))
    this.notify()
  }
  setSpeed(speed: number) {
    this.speed = speed
    this.notify()
  }
}

export function usePlayback(end: number, busy: boolean, initialTime = 0) {
  const [clock] = useState(() => {
    const value = new Playback()
    value.time = initialTime
    return value
  })
  useLayoutEffect(() => {
    clock.end = end
    clock.seek(clock.time)
    if (busy) clock.pause()
    return () => clock.pause()
  }, [clock, end, busy])
  return clock
}

export function useReadout(clock: Playback) {
  useSyncExternalStore(clock.subscribe, clock.snapshot)
  return clock.time
}

export function frameAt<T extends { timestamp: number }>(frames: T[], time: number) {
  let lo = 0, hi = frames.length
  while (lo + 1 < hi) {
    const i = (lo + hi) >>> 1
    if (frames[i].timestamp <= time) lo = i
    else hi = i
  }
  return frames[lo]
}
