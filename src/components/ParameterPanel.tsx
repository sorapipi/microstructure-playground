import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { SlidersHorizontal } from 'lucide-react'
import type { Playback } from '../state/useWorkerSim'
import { mountCanvas, type Plot } from '../renderers/canvasKit'

export function ParameterPanel({ children }: { children: ReactNode }) {
  return <section className="card parameters">
    <h2><SlidersHorizontal size={16} /> Parameters</h2>{children}
  </section>
}

interface SliderProps {
  label: string
  value: number
  min: number
  max: number
  step: number
  unit?: string
  change: (x: number) => void
}

export function Slider({ label, value, min, max, step, unit, change }: SliderProps) {
  const digits = String(step).split('.')[1]?.length ?? 0
  return <label className="slider">
    <span className="row">{label}<output>{value.toFixed(digits)}{unit}</output></span>
    <input type="range" min={min} max={max} step={step} value={value}
      aria-label={label} onChange={e => change(+e.target.value)} />
  </label>
}

export function Chart({ label, height, clock, paint, timeline = true, live = true }: {
  label: string; height: number; clock: Playback; paint: (plot: Plot, time: number) => void; timeline?: boolean; live?: boolean
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => mountCanvas(ref.current!, clock, paint, timeline, live), [clock, paint, timeline, live])
  return <canvas ref={ref} style={{ height }} role="img" aria-label={label} className={timeline ? 'timeline' : ''} />
}

export function Legend({ items }: { items: [string, string][] }) {
  return <div className="legend">{items.map(([name, color]) =>
    <span key={name}><i style={{ background: color }} />{name}</span>)}</div>
}
