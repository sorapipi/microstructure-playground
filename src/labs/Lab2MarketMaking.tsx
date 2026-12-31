import { useState } from 'react'
import { Activity, ChartNoAxesCombined } from 'lucide-react'
import { LAB2_PRESETS as presets } from '../engine/presets'
import type { Lab2Config, Lab2Result, MakerResult } from '../engine/types'
import { frameAt, usePlayback, useReadout, useWorkerSim, type Playback } from '../state/useWorkerSim'
import { Toolbar, Transport } from '../components/Toolbar'
import { Chart, Legend, ParameterPanel, Slider } from '../components/ParameterPanel'
import { Equation } from '../components/Equation'
import { color } from '../renderers/canvasKit'
import { mmCanvas, markoutCanvas } from '../renderers/mmCanvas'

function toxicity(v: number | null) {
  return v === null ? '' : v >= 0.75 ? 'ask' : v >= 0.5 ? 'warn' : 'bid'
}

function Score({ title, maker, peak }: { title: string; maker: MakerResult; peak: number | null }) {
  const { totalPnL, spreadCapture, inventoryDrag } = maker.terminal
  return <section className="card score">
    <div className="row"><h2>{title}</h2>
      <small className={'badge ' + toxicity(peak)}>Peak VPIN {peak?.toFixed(2) ?? '—'}</small></div>
    <div className="profit">Terminal PnL
      <strong className={totalPnL < 0 ? 'ask' : 'bid'}>{totalPnL > 0 ? '+' : ''}{totalPnL.toFixed(1)}</strong> ticks
    </div>
    <dl>
      <div><dt>Spread capture</dt><dd>{spreadCapture.toFixed(1)}</dd></div>
      <div><dt>Inventory drag</dt><dd>{inventoryDrag.toFixed(1)}</dd></div>
      <div><dt>Max |inventory|</dt><dd>{maker.maxAbsInventory}</dd></div>
      <div><dt>Fills</dt><dd>{maker.fillCount}</dd></div>
      <div><dt>Sharpe / √s</dt><dd>{maker.sharpe.toFixed(3)}</dd></div>
    </dl>
  </section>
}

function Live({ clock, result }: { clock: Playback; result: Lab2Result }) {
  const frame = frameAt(result.frames, useReadout(clock))
  return <div className="tape">
    <code>Mid {frame.midTick.toFixed(1)}</code>
    <code>Naive q {frame.naive.inventory}</code>
    <code>A-S q {frame.avellanedaStoikov.inventory}</code>
    <code className={toxicity(frame.vpin)}>VPIN {frame.vpin?.toFixed(2) ?? '—'}</code>
    <code>OFI {frame.ofi}</code>
  </div>
}

export function Lab2MarketMaking() {
  const [index, setIndex] = useState(0)
  const [strength, setStrength] = useState(1)
  const [config, set] = useState<Lab2Config>(presets[0].config)
  const sim = useWorkerSim('lab2', config)
  const result = sim.data
  const clock = usePlayback(result?.endTime ?? config.duration, sim.status !== 'ready')
  const enabled = config.toxicFlow.length > 0
  const finite = config.horizon === 'finite'
  function change(p: Partial<Lab2Config>) { set(prev => ({ ...prev, ...p })) }
  function select(i: number) {
    clock.seek(0)
    setIndex(i)
    setStrength(1)
    set({ ...presets[i].config })
  }
  function bursts(scale: number) {
    const source = presets[index].config.toxicFlow
    return (source.length ? source : presets[1].config.toxicFlow)
      .map(b => ({ ...b, qty: Math.max(1, Math.round(b.qty * scale)) }))
  }
  return <>
    <Toolbar lab={1} presets={presets} preset={index} seed={config.seed} select={select}
      changeSeed={seed => change({ seed })} run={() => { clock.seek(0); change({}) }} />
    <div className="layout">
      <aside>
        <ParameterPanel>
          <h3>Avellaneda–Stoikov</h3>
          <Slider label="Risk aversion γ" min={0.001} max={0.25} step={0.001}
            value={config.riskAversion} change={riskAversion => change({ riskAversion })} />
          <Slider label="Volatility σ" min={0.1} max={4} step={0.1}
            value={config.volatility} change={volatility => change({ volatility })} />
          <Slider label="Liquidity κ" min={0.25} max={6} step={0.05}
            value={config.kappa} change={kappa => change({ kappa })} />
          <div className="segment horizon">
            <button aria-pressed={finite} onClick={() => change({ horizon: 'finite' })}>Finite</button>
            <button aria-pressed={!finite} onClick={() => change({ horizon: 'stationary' })}>Stationary</button>
          </div>
          <h3>Quoting limits</h3>
          <Slider label="Naive half-spread" min={0.5} max={5} step={0.5}
            value={config.halfSpreadTicks} change={halfSpreadTicks => change({ halfSpreadTicks })} />
          <Slider label="Max inventory" min={5} max={200} step={5}
            value={config.maxInventory} change={maxInventory => change({ maxInventory })} />
          <label className="row toggle">Toxic flow
            <input type="checkbox" role="switch" checked={enabled}
              onChange={() => change({ toxicFlow: enabled ? [] : bursts(strength) })} /></label>
          {enabled && <>
            <Slider label="Burst strength" min={0.1} max={2} step={0.1} value={strength} unit="×"
              change={x => { setStrength(x); change({ toxicFlow: bursts(x) }) }} />
            {config.toxicFlow.map(b => <small key={b.startTime}>
              {b.direction} {b.qty} every {b.intervalSec}s · {b.startTime}–{b.endTime}s
            </small>)}
          </>}
        </ParameterPanel>
        <section className="card model"><h2>Optimal quotes</h2>
          <Equation tex={String.raw`r_t=s_t-q_t\gamma\sigma^2\tau`} />
          <Equation tex={String.raw`\delta^*=\gamma\sigma^2\tau+\frac{2}{\gamma}\ln\!\left(1+\frac{\gamma}{\kappa}\right)`} />
          <p>Quote half the optimal spread δ* on either side of the reservation price.
            {finite ? ' Time remaining is floored at ' + config.tauMin + ' s.' :
              ' Effective horizon is fixed at ' + config.tauEff + ' s.'}</p>
        </section>
      </aside>
      <div className="panels">
        <Transport clock={clock} {...sim} truncated={result?.truncated} />
        {result && <>
          <div className="scores">
            <Score title="Naive" maker={result.naive} peak={result.peakVpin} />
            <Score title="Avellaneda–Stoikov" maker={result.avellanedaStoikov} peak={result.peakVpin} />
          </div>
          <section className="card plot">
            <div className="row"><h2><Activity size={17} />Quotes, inventory & PnL</h2>
              <Legend items={[[ 'Mid', color.ink ], ['Naive', color.blue], ['A-S', color.accent], ['Burst', color.amber]]} />
            </div>
            <Live clock={clock} result={result} />
            <Legend items={[[ 'Spread capture', color.bid ], ['Inventory drag', color.ask],
              ['Naive total', color.blue], ['A-S total', color.accent]]} />
            <Chart label="Active quotes, inventory, PnL components, VPIN and frame OFI" height={725} clock={clock}
              paint={plot => mmCanvas(plot, result, config.toxicFlow)} />
          </section>
          <section className="card plot">
            <div className="row"><h2><ChartNoAxesCombined size={17} />Adverse selection · Markout(Δt)</h2>
              <Legend items={[[ 'Naive', color.blue ], ['A-S', color.accent]]} /></div>
            <p>Volume-weighted ticks per fill by horizon · Negative values indicate adverse selection.</p>
            <Chart label="Markout by forward horizon in seconds" height={190} clock={clock} timeline={false} live={false}
              paint={plot => markoutCanvas(plot, result)} />
          </section>
        </>}
      </div>
    </div>
  </>
}
