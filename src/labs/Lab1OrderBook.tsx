import { useMemo, useState } from 'react'
import { ArrowDownRight, ArrowUpRight, Eraser, Zap, ListOrdered, Activity, Layers } from 'lucide-react'
import { LAB1_PRESETS as presets } from '../engine/presets'
import { branchingMatrix, spectralRadius } from '../engine/hawkesOrderFlow'
import type { Lab1Config, Lab1Result, ManualShock, Matrix6, Vector6 } from '../engine/types'
import { frameAt, usePlayback, useReadout, useWorkerSim, type Playback } from '../state/useWorkerSim'
import { Toolbar, Transport } from '../components/Toolbar'
import { ParameterPanel, Slider, Chart, Legend } from '../components/ParameterPanel'
import { Equation } from '../components/Equation'
import { depthCanvas } from '../renderers/depthCanvas'
import { cascadeCanvas } from '../renderers/cascadeCanvas'
import { color } from '../renderers/canvasKit'

function initial(index: number) {
  const base: Lab1Config = presets[index].config
  return { index, seed: base.seed, mu: 1, coupling: 1, beta: base.beta[0][0],
    lotSize: base.lotSize, shocks: base.manualShocks ?? [] }
}

function configuration(p: ReturnType<typeof initial>): Lab1Config {
  const base = presets[p.index].config
  return { ...base, seed: p.seed, lotSize: p.lotSize, manualShocks: p.shocks,
    mu: base.mu.map(x => x * p.mu) as Vector6,
    alpha: base.alpha.map((row, i) => row.map((x, j) => i === j ? x : x * p.coupling)) as Matrix6,
    beta: base.beta.map(row => row.map(() => p.beta)) as Matrix6 }
}

type Live = { clock: Playback; result: Lab1Result }

function Prices({ clock, result }: Live) {
  const frame = frameAt(result.frames, useReadout(clock))
  return <div className="prices">
    <div>Best bid<strong className="bid">{frame.bestBid ?? '—'}</strong></div>
    <div>Midprice<strong>{frame.midPriceTick?.toFixed(1) ?? '—'}</strong></div>
    <div>Best ask<strong className="ask">{frame.bestAsk ?? '—'}</strong></div>
    <div>Spread<strong>{frame.spreadTicks ?? '—'} <small>ticks</small></strong></div>
  </div>
}

function Queue({ clock, result }: Live) {
  const { queue: q } = frameAt(result.frames, useReadout(clock))
  return <section className="card queue">
    <div className="row"><h2><ListOrdered size={17} />Queue position</h2><code>#{result.trackedOrderId}</code></div>
    {q ? <>
      <div className="row"><span className={q.side === 'BUY' ? 'bid' : 'ask'}>{q.side} {q.qty} @ {q.priceTick}</span>
        <small>FIFO · #{q.aheadCount + 1}</small></div>
      <div className="meter">
        <i style={{ width: 100 * q.aheadQty / q.levelTotalQty + '%', background: color.pale }} />
        <i style={{ width: 100 * q.qty / q.levelTotalQty + '%', background: color.accent }} />
      </div>
      <small>{q.aheadQty} qty · {q.aheadCount} orders ahead · {q.levelTotalQty} at level</small>
    </> : <p>Order left the queue. Rewind to inspect its position.</p>}
  </section>
}

const intensityColors = ['#bcd8f7', '#8782ef', '#f8b964']
const labels = ['μ · Base', 'Self', 'Cross']
function Intensity({ clock, result }: Live) {
  const { intensity: { totals: t } } = frameAt(result.frames, useReadout(clock))
  const parts = [t.background, t.selfExcitation, t.crossExcitation].map(x => x * 100 / t.totalIntensity)
  return <section className="card rates">
    <div className="row"><h2><Activity size={16} />Intensity</h2><code>{t.totalIntensity.toFixed(1)} / s</code></div>
    <div className="meter">{parts.map((v, i) =>
      <i key={i} style={{ width: v + '%', background: intensityColors[i] }} />)}</div>
    <div className="row">{parts.map((v, i) =>
      <div key={i}><small>{labels[i]}</small><strong>{v.toFixed(1)}%</strong></div>)}</div>
  </section>
}

function Tape({ clock, result }: Live) {
  const { eventCount } = frameAt(result.frames, useReadout(clock))
  return <div className="tape">
    <small>{eventCount} events</small>
    {result.tape.slice(Math.max(0, eventCount - 8), eventCount).reverse().map((e, i) =>
      <code key={eventCount - i} className={e.channel % 2 ? 'ask' : 'bid'}>
        {e.shock && '⚡'}{e.type.replace('_', ' ')} <small>{e.timestamp.toFixed(2)}s</small>
      </code>)}
  </div>
}

export function Lab1OrderBook() {
  const [p, set] = useState(() => initial(0))
  const config = useMemo(() => configuration(p), [p])
  const rho = useMemo(() => spectralRadius(branchingMatrix(config)), [config])
  const sim = useWorkerSim('lab1', config)
  const result = sim.data
  const busy = sim.status !== 'ready'
  const clock = usePlayback(result?.endTime ?? config.duration, busy, 0.5)
  function change(patch: Partial<typeof p>) { set(prev => ({ ...prev, ...patch })) }
  function inject(shock: ManualShock) {
    clock.pause()
    change({ shocks: [...p.shocks, shock] })
    // The tape keeps exact time. Display the first frame containing the pulse.
    clock.seek(Math.ceil(shock.timestamp * config.fps) / config.fps)
  }
  return <>
    <Toolbar lab={0} presets={presets} preset={p.index} seed={p.seed}
      select={index => { clock.seek(0); set(initial(index)) }}
      changeSeed={seed => change({ seed })} run={() => { clock.seek(0); change({}) }} />
    <div className="layout">
      <aside>
        <ParameterPanel>
          <Slider label="Baseline μ" value={p.mu} min={0.1} max={3} step={0.1} unit="×" change={mu => change({ mu })} />
          <Slider label="Cross coupling" value={p.coupling} min={0} max={3} step={0.05} unit="×"
            change={coupling => change({ coupling })} />
          <Slider label="Decay β" value={p.beta} min={1} max={14} step={0.25} unit=" / s" change={beta => change({ beta })} />
          <Slider label="Lot size" value={p.lotSize} min={1} max={30} step={1} change={lotSize => change({ lotSize })} />
          <div className="stability">
            <div className="row"><code>ρ(G) = {rho.toFixed(3)}</code>
              <span className={'badge ' + (rho < 1 ? 'bid' : 'ask')}>{rho < 1 ? 'Stationary' : 'Unstable'}</span></div>
            <div className="meter"><i style={{ width: Math.min(100, rho * 100) + '%',
              background: rho < 1 ? color.bid : color.ask }} /></div>
            <small>Branching ratio · critical at 1</small>
          </div>
        </ParameterPanel>
        <section className="card shocks">
          <div className="row"><h2><Zap size={16} />Inject shock</h2><code>{p.shocks.length} set</code></div>
          <button disabled={busy} className="btn ask" onClick={() => inject({
            timestamp: clock.time, type: 'MARKET_SWEEP_SELL', qty: 60 })}>
            <ArrowDownRight size={16} />Sell Market Sweep <small>60</small></button>
          <button disabled={busy} className="btn bid" onClick={() => inject({
            timestamp: clock.time, type: 'MARKET_SWEEP_BUY', qty: 60 })}>
            <ArrowUpRight size={16} />Buy Market Sweep <small>60</small></button>
          <button disabled={busy} className="btn warn" onClick={() => inject({
            timestamp: clock.time, type: 'CANCEL_STORM_BID', count: 24 })}>
            <Zap size={16} />Bid Cancel Storm <small>24</small></button>
          <button disabled={!p.shocks.length} onClick={() => change({ shocks: [] })}><Eraser size={14} />Clear Shocks</button>
        </section>
        <section className="card model">
          <h2>Six-channel Hawkes</h2>
          <Equation tex={String.raw`\lambda_i(t)=\mu_i+\sum_{j=1}^6\sum_{t_k^j<t}\alpha_{ij}e^{-\beta_{ij}(t-t_k^j)}`} />
          <p>Each arrival lifts its own channel and can excite five others. The effect decays exponentially.</p>
        </section>
      </aside>
      <div className="panels">
        <Transport clock={clock} {...sim} truncated={result?.truncated} />
        {result && <>
          <div className="overview">
            <section className="card plot">
              <div className="row"><h2><Layers size={17} />L3 depth</h2>
                <Legend items={[[ 'Bid', color.bid ], ['Ask', color.ask], ['FIFO', color.accent]]} /></div>
              <Prices result={result} clock={clock} />
              <Chart label="Cumulative quantity against price ticks" height={208} clock={clock} timeline={false}
                paint={(plot, time) => depthCanvas(plot, frameAt(result.frames, time))} />
            </section>
            <div className="live"><Queue clock={clock} result={result} /><Intensity clock={clock} result={result} /></div>
          </div>
          <section className="card plot">
            <div className="row"><h2><Activity size={17} />Hawkes cascades</h2>
              <Legend items={labels.map((s, i) => [s, intensityColors[i]])} /></div>
            <p>Midprice and spread in ticks · Drag to scrub the event tape</p>
            <Chart label="Midprice, spread, stacked arrival rates and order flow" height={430}
              clock={clock} paint={plot => cascadeCanvas(plot, result)} />
            <Tape result={result} clock={clock} />
          </section>
        </>}
      </div>
    </div>
  </>
}
