import { useEffect, useState } from 'react'
import { Dice5, Pause, Play, RotateCcw, RefreshCw, SkipBack } from 'lucide-react'
import { useReadout, type Playback } from '../state/useWorkerSim'
import { labs } from './Header'

interface ToolbarProps {
  presets: readonly { name: string }[]
  lab: number
  preset: number
  seed: number
  select: (i: number) => void
  changeSeed: (seed: number) => void
  run: () => void
}

export function Toolbar({ presets, lab, preset, seed, select, changeSeed, run }: ToolbarProps) {
  const [draft, setDraft] = useState(String(seed))
  useEffect(() => setDraft(String(seed)), [seed])
  function accept() {
    const n = Number(draft)
    const valid = draft.trim() && Number.isSafeInteger(n)
    setDraft(String(valid ? n : seed))
    if (valid && n !== seed) changeSeed(n)
  }
  return <div className="toolbar">
    <h1>{labs[lab][1]}</h1>
    <div className="actions">
      <select aria-label="Preset" value={preset} onChange={e => select(+e.target.value)}>
        {presets.map(({ name }, i) => <option key={name} value={i}>{name}</option>)}
      </select>
      <div className="seed">Seed
        <input type="number" aria-label="Seed" value={draft} onChange={e => setDraft(e.target.value)}
          onBlur={accept} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }} />
        <button aria-label="Random seed" title="Random seed" onClick={() => changeSeed(Math.floor(Math.random() * 1e6))}>
          <Dice5 size={17} /></button>
      </div>
      <button className="btn" onClick={run}><RefreshCw size={15} /> Re-run</button>
      <button className="btn" title="Reset preset" onClick={() => select(preset)}><RotateCcw size={15} /> Reset</button>
    </div>
  </div>
}

interface TransportProps {
  clock: Playback
  status: string
  computeMs: number
  error: string | null
  truncated?: boolean
}

export function Transport({ clock, status, computeMs, error, truncated }: TransportProps) {
  const t = useReadout(clock)
  const busy = status !== 'ready'
  return <div className="card transport">
    <button className="primary" disabled={busy} onClick={() => clock.toggle()}>
      {clock.playing ? <Pause size={15} /> : <Play size={15} fill="currentColor" />}
      {clock.playing ? 'Pause' : 'Play'}</button>
    <button title="Rewind" aria-label="Rewind" onClick={() => clock.seek(0)}><SkipBack size={16} /></button>
    <code>{t.toFixed(2)} <span>/ {clock.end.toFixed(2)} s</span></code>
    <input type="range" aria-label="Playback time" min="0" max={clock.end} step="any" disabled={busy}
      value={t} onPointerDown={() => clock.pause()} onChange={e => clock.seek(+e.target.value)} />
    <div className="segment">{[0.5, 1, 2].map(speed =>
      <button key={speed} aria-pressed={clock.speed === speed} onClick={() => clock.setSpeed(speed)}>{speed}×</button>)}</div>
    <small role="status" className={error || truncated ? 'warn' : ''}>
      {error || (busy ? 'Computing…' : truncated ? 'Event cap reached' :
        clock.playing && clock.fps ? 'Replay · ' + clock.fps + ' fps' : 'Worker · ' + computeMs.toFixed(0) + ' ms')}
    </small>
  </div>
}
