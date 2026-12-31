import { useEffect, useRef, useState } from 'react'
import { Download, Link2, Dice5, Pause, Play, RotateCcw, RefreshCw, SkipBack } from 'lucide-react'
import { exportExperiment, type Snapshot } from '../state/exportUtils'
import { encodeUrlState, effectiveEta, type UrlState } from '../state/urlState'
import { useReadout, type Playback } from '../state/useWorkerSim'
import { labs } from './Header'

// Keep the previous charts in place through slider debounce. Bind the input
// to a result only when the worker publishes that result.
export function useResultConfig<C>(config: C, result: unknown) {
  const [display, setDisplay] = useState({ config, result })
  if (display.result !== result) {
    setDisplay({ config, result })
    return config
  }
  return display.config
}

interface ToolbarProps {
  presets: readonly { name: string }[]
  state: UrlState
  snapshot: Snapshot | null
  select: (i: number) => void
  changeSeed: (seed: number) => void
  run: () => void
}

export function Toolbar({ presets, state, snapshot, select, changeSeed, run }: ToolbarProps) {
  const { preset, seed } = state
  const title = labs[state.lab - 1][1]
  const local = state.lab === 4 && state.source === 'local'
  const replay = state.lab === 4 && state.source !== 'simulation'
  const menu = useRef<HTMLDetailsElement>(null)
  const [notice, notify] = useState('')
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => notify(''), 4000)
    return () => clearTimeout(timer)
  }, [notice])
  async function share() {
    try {
      history.replaceState(history.state, '', encodeUrlState(state))
    } catch { notify('Unable to update link'); return }
    try {
      await navigator.clipboard.writeText(location.href)
      notify(local ? 'Settings copied · CSV excluded' : 'Link copied')
    } catch { notify('Copy the link from the address bar') }
  }
  async function save(format: 'PNG' | 'CSV' | 'JSON') {
    menu.current!.open = false
    if (!snapshot) return
    try { await exportExperiment(format, state, snapshot, title, presets[preset].name) }
    catch { notify('Export failed · please try again') }
  }
  const [draft, setDraft] = useState(String(seed))
  useEffect(() => setDraft(String(seed)), [seed])
  function accept() {
    const n = Number(draft)
    const valid = draft.trim() && Number.isSafeInteger(n)
    setDraft(String(valid ? n : seed))
    if (valid && n !== seed) changeSeed(n)
  }
  return <div className="toolbar">
    <h1>{title}</h1>
    <div className="actions">
      <select disabled={replay} aria-label="Preset" value={preset} onChange={e => select(+e.target.value)}>
        {replay ? <option value={preset}>{local ? 'Local CSV' :
          state.source === 'hawkes_bursty' ? 'Sample Hawkes CSV' : 'Sample Poisson CSV'}</option> :
          presets.map(({ name }, i) => <option key={name} value={i}>{name}</option>)}
      </select>
      <div className="seed">Seed
        <input type="number" disabled={local} aria-label="Seed" value={draft} onChange={e => setDraft(e.target.value)}
          onBlur={accept} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }} />
        <button disabled={local} aria-label="Random seed" title="Random seed" onClick={() => changeSeed(Math.floor(Math.random() * 1e6))}>
          <Dice5 size={17} /></button>
      </div>
      <button className="btn" onClick={run}><RefreshCw size={15} /> Re-run</button>
      <button className="btn" title="Reset preset" onClick={() => select(preset)}><RotateCcw size={15} /> Reset</button>
      <button className="btn" disabled={state.lab === 3 && effectiveEta(state.params) <= 0}
        onClick={share} title={local ? 'Only settings are shared. Reopen the file locally.' : 'Copy experiment link'}>
        <Link2 size={15} />Share</button>
      <details ref={menu} className="export-menu"
        onKeyDown={e => { if (e.key === 'Escape') e.currentTarget.open = false }}
        onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false }}>
        <summary className="btn"><Download size={15} />Export</summary>
        <div className="card">
          {(['PNG', 'CSV', 'JSON'] as const).map(f =>
            <button key={f} disabled={!snapshot} onClick={() => save(f)}>{f}</button>)}
        </div>
      </details>
      {notice && <span className="toast" role="status">{notice}</span>}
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
