import { useEffect, useRef, useState } from 'react'
import { Download, FileUp, ShieldCheck, X } from 'lucide-react'
import { generateSampleCsv } from '../engine/csvReplay'
import type { SampleKind } from '../engine/types'
import { download } from '../state/exportUtils'

export type LocalCsv = { name: string; text: string }
type Props = {
  seed: number
  load: (source: SampleKind | 'local', file?: LocalCsv) => void
  close: () => void
  error: string | null
  busy: boolean
}
const samples = [['hawkes_bursty', 'Hawkes'], ['poisson_calm', 'Poisson']] as const

export function CsvReplayModal({ seed, load, close, error, busy }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [reading, setReading] = useState(false)
  const [problem, setProblem] = useState('')
  const [drag, setDrag] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const pending = useRef(false)
  useEffect(() => { dialog.current?.showModal() }, [])
  useEffect(() => {
    if (submitted && busy) pending.current = true
    if (pending.current && !busy && !error) close()
  }, [submitted, busy, error, close])
  function submit(source: SampleKind | 'local', file?: LocalCsv) {
    pending.current = false
    setProblem('')
    setSubmitted(true)
    load(source, file)
  }
  async function read(file?: File) {
    if (!file || reading || busy) return
    setReading(true)
    setProblem('')
    try {
      const text = await file.text()
      if (dialog.current?.open) submit('local', { name: file.name, text })
    } catch { setProblem('Could not read this file. Choose a readable CSV.') }
    finally { setReading(false) }
  }
  return <dialog ref={dialog} className="csv-modal" aria-labelledby="csv-title" onClose={close}>
    <div className="row"><h2 id="csv-title">Local CSV Replay</h2>
      <button aria-label="Close CSV import" onClick={close}><X size={18} /></button></div>
    <p className="bid"><ShieldCheck size={15} /> Zero upload · parsed in a browser worker</p>
    <label className={'dropzone' + (drag ? ' drag' : '')}
      onDragOver={e => { e.preventDefault(); setDrag(true) }} onDragLeave={() => setDrag(false)}
      onDrop={e => { e.preventDefault(); setDrag(false); void read(e.dataTransfer.files[0]) }}>
      <FileUp size={24} />Drop a CSV or choose a file
      <input type="file" accept=".csv,text/csv" disabled={busy || reading} onChange={e => {
        void read(e.target.files?.[0])
        e.target.value = ''
      }} />
    </label>
    {reading || busy ? <p role="status">{reading ? 'Reading file…' : 'Parsing and computing…'}</p> :
      (problem || error) && <p role="alert" className="ask">{problem || error}</p>}
    <p className="badge warn">Timestamps in seconds, sorted ascending. Truncated after 50,000 data rows.</p>
    <h3>L1 + Trade</h3>
    <code>timestamp,bid_px,bid_sz,ask_px,ask_sz,trade_px,trade_sz,trade_sign</code>
    <p>The last three fields are optional as a group. Leave all three blank for quote-only rows. Use +1 for buys and −1 for sells.</p>
    <h3>Event stream</h3>
    <code>timestamp,event_type,side,price,qty</code>
    <p>Use limit, cancel or trade with BUY or SELL. Trades use the aggressor side.
      Begin with limit orders on both sides to reconstruct the best quotes.</p>
    <h3>Sample data · seed {seed}</h3>
    {samples.map(([kind, name]) => <div key={kind} className="row">
      <button className="btn" disabled={busy || reading} onClick={() => submit(kind)}>Load Sample {name} CSV</button>
      <button onClick={() => download(new Blob([generateSampleCsv(kind, seed).replaceAll('\n', '\r\n') + '\r\n'],
        { type: 'text/csv;charset=utf-8' }), name.toLowerCase() + '-' + seed + '.csv')}>
        <Download size={14} />Download Sample {name} CSV</button>
    </div>)}
  </dialog>
}
