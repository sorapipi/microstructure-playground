import { memo, useMemo, useState } from 'react'
import { Activity, ChartScatter, FileUp, ChartColumn, ChartSpline } from 'lucide-react'
import { LAB4_PRESETS as presets } from '../engine/presets'
import { generateSampleCsv } from '../engine/csvReplay'
import { diagnosticState, type LabProps } from '../state/urlState'
import { usePlayback, useWorkerSim, type Playback } from '../state/useWorkerSim'
import type { Output } from '../worker/simulation.worker'
import { Toolbar } from '../components/Toolbar'
import { CsvReplayModal, type LocalCsv } from '../components/CsvReplayModal'
import { Chart, Legend, ParameterPanel, Slider } from '../components/ParameterPanel'
import { color } from '../renderers/canvasKit'
import { acfChart, kyleChart, qqChart, tailChart } from '../renderers/diagCanvas'

export type { LocalCsv }
type Props = LabProps<4> & { file: LocalCsv | null; setFile: (file: LocalCsv | null) => void }

function fmt(n?: number | null) {
  return n == null || !Number.isFinite(n) ? 'N/A' : String(+n.toPrecision(4))
}

function isReplay(data: Output<'lab4'>): data is Output<'csvReplay'> {
  return 'schema' in data
}

const Panels = memo(function Panels({ result, clock }: { result: Output<'lab4'>; clock: Playback }) {
  const { signs, returns, impact, arrivals, observations } = result
  const significant = signs && signs.acf[0].rho > signs.confidenceBand
  const chart = { height: 220, clock, live: false, timeline: false }
  return <div className="diagnostics">
    <section className="card plot">
      <div className="row"><h2><ChartColumn size={17} />Trade-sign ACF</h2><small>{observations.trades.length} trades</small></div>
      <p>ρ(1) = {fmt(signs?.acf[0].rho)} · Bartlett 95% ±{fmt(signs?.confidenceBand)}</p>
      <Chart {...chart} label="Lag correlation and Bartlett 95% band" paint={plot => acfChart(plot, signs)} />
      <p>{!signs ? 'ACF unavailable' : significant ? 'Power-law fit γ̂ sign = ' + fmt(signs.gammaSign) :
        'No significant lag-1 memory'}</p>
    </section>
    <section className="card plot">
      <div className="row"><h2><ChartSpline size={17} />Return tails</h2><small>{returns.count} returns</small></div>
      <p>Excess kurtosis {fmt(returns.excessKurtosis)} · Hill α̂ {fmt(returns.hillAlpha)}</p>
      <Chart {...chart} label="Return CCDF against the Gaussian tail" paint={plot => tailChart(plot, returns)} />
      <Legend items={[[ 'Empirical CCDF', color.accent ], ['Gaussian erfc(z/√2)', color.muted]]} />
    </section>
    <section className="card plot">
      <div className="row"><h2><ChartScatter size={17} />OFI → ΔP</h2><small>{impact?.sampleCount ?? 'N/A'} bins</small></div>
      <p>Kyle’s λ̂ {fmt(impact?.slope)} · R² {fmt(impact?.rSquared)} · t {fmt(impact?.tStat)}</p>
      <Chart {...chart} label="Order flow imbalance and fitted price impact" paint={plot => kyleChart(plot, impact)} />
      <Legend items={[[ 'Binned ΔP', color.blue ], ['OLS fit', color.accent]]} />
    </section>
    <section className="card plot">
      <div className="row"><h2><Activity size={17} />Inter-arrival Q–Q</h2><small>{arrivals.count} positive gaps</small></div>
      <p>CV {fmt(arrivals.dispersionIndex)} · KS Dₙ {fmt(arrivals.ksStatistic)} · p ≈ {fmt(arrivals.pValue)}</p>
      <Chart {...chart} label="Empirical gaps vs exponential diagonal" paint={plot => qqChart(plot, arrivals)} />
      <p>MLE-fitted exponential · asymptotic p is approximate and can be conservative.
        {arrivals.zeroGapCount > 0 && ' Excluded ' + arrivals.zeroGapCount + ' zero gaps.'}</p>
    </section>
  </div>
})

export function Lab4Diagnostics({ p, set, file, setFile }: Props) {
  const [open, setOpen] = useState(false)
  const { seed, source, preset, duration, returnBinSec, ofiBinSec, maxLag } = p
  const simulated = source === 'simulation'
  const missing = source === 'local' && !file
  const text = useMemo(() => source === 'simulation' ? '' : source === 'local' ? file?.text ?? '' :
    generateSampleCsv(source, seed), [source, seed, file])
  const input = useMemo(() => {
    const { seed, preset, duration, returnBinSec, ofiBinSec, maxLag } = p
    return p.source === 'simulation' ?
      { ...presets[preset].config, seed, duration, returnBinSec, ofiBinSec, maxLag } :
      { csvText: text, maxRows: 50000, returnBinSec, ofiBinSec, maxLag }
  }, [p, text])
  const sim = useWorkerSim(simulated ? 'lab4' : 'csvReplay', input)
  const result = !missing && sim.status === 'ready' ? sim.data : null
  const clock = usePlayback(0, true)
  const filename = source === 'local' ? file?.name : (source === 'hawkes_bursty' ? 'hawkes' : 'poisson') + '-' + seed + '.csv'
  function change(patch: Partial<typeof p>) { set({ ...p, ...patch }) }
  const busy = !missing && (sim.status === 'computing' || sim.status === 'idle')
  const error = missing ? null : sim.error
  return <>
    <Toolbar state={p} presets={presets} select={i => set(diagnosticState(i))}
      changeSeed={seed => change({ seed })} run={() => change({})}
      snapshot={result && { lab: 4, result, config: simulated ? { ...presets[preset].config, seed, duration,
        returnBinSec, ofiBinSec, maxLag } : { seed, duration, returnBinSec, ofiBinSec, maxLag, observations: result.observations } }} />
    <div className="layout">
      <aside>
        <ParameterPanel>
          {simulated && <Slider label="Duration" value={duration} min={10} max={300} step={5} unit=" s"
            change={duration => change({ duration })} />}
          <Slider label="Return bin" value={returnBinSec} min={0.05} max={5} step={0.05} unit=" s"
            change={returnBinSec => change({ returnBinSec })} />
          <Slider label="OFI bin" value={ofiBinSec} min={0.1} max={10} step={0.1} unit=" s"
            change={ofiBinSec => change({ ofiBinSec })} />
          <Slider label="Max lag" value={maxLag} min={1} max={100} step={1} change={maxLag => change({ maxLag })} />
        </ParameterPanel>
        <section className="card model">
          <h2>Counting trades</h2>
          <p>Simulated market orders count once at their volume-weighted fill price. Each CSV trade row
            counts separately, even with identical timestamps and signs.</p>
          <p>Bins start at the first two-sided quote. Only complete intervals contribute.</p>
          {!simulated && <p>Share includes settings only for private files. JSON downloads include parsed observations.</p>}
        </section>
      </aside>
      <div className="panels">
        <section className="card source">
          <div className="row">
            <div className="segment">
              <button aria-pressed={simulated} onClick={() => change({ source: 'simulation' })}>Simulated Stream</button>
              <button aria-pressed={!simulated} onClick={() => {
                if (simulated && file) change({ source: 'local' })
                else setOpen(true)
              }}>Local CSV Replay</button>
            </div>
            <button className="btn" onClick={() => setOpen(true)}><FileUp size={15} />Open CSV</button>
            <small role="status">{missing ? 'Choose your local file to replay these settings.' : busy ? 'Computing…' :
              error ? 'Replay unavailable' : 'Worker · ' + sim.computeMs.toFixed(0) + ' ms'}</small>
          </div>
          {error && <p role="alert" className="ask">{error}</p>}
          {result && isReplay(result) && <>
            <p><span className="badge bid">{filename} · {result.schema === 'l1' ? 'L1' : 'Events'} · {result.rowCount.toLocaleString('en-US')} rows</span></p>
            {result.warnings.map(w => <p className="warn" key={w}>{w}</p>)}
          </>}
        </section>
        {sim.data && !missing && <div aria-busy={busy} className="diagnostic-output">
          <Panels result={sim.data} clock={clock} />
        </div>}
      </div>
    </div>
    {open && <CsvReplayModal seed={seed} close={() => setOpen(false)} error={error} busy={busy}
      load={(source, next) => { if (next) setFile(next); change({ source }) }} />}
  </>
}
