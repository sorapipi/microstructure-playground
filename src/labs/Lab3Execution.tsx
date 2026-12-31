import { useMemo } from 'react'
import { Activity, ChartNoAxesCombined, Layers } from 'lucide-react'
import { LAB3_PRESETS as presets } from '../engine/presets'
import { EXECUTION_STRATEGIES as strategies, type ExecutionStrategy, type Lab3Config, type Lab3Result } from '../engine/types'
import { effectiveEta, executionRanges, executionState, type LabProps } from '../state/urlState'
import { usePlayback, useWorkerSim } from '../state/useWorkerSim'
import { Toolbar, Transport, useResultConfig } from '../components/Toolbar'
import { Chart, Legend, ParameterPanel, Slider } from '../components/ParameterPanel'
import { Equation } from '../components/Equation'
import { color } from '../renderers/canvasKit'
import { impactPath, inventory, riskChart, style } from '../renderers/execCanvas'

function Costs({ result, config, active }: { result: Lab3Result; config: Lab3Config; active: ExecutionStrategy }) {
  const bps = 10000 / (config.targetQty * config.initialMidTick)
  return <section className="card plot">
    <div className="row"><h2>Implementation shortfall</h2><small>All costs in bps</small></div>
    <div className="table-wrap"><table>
      <thead><tr>{['Strategy', 'Total IS', 'Permanent', 'Temp & spread', 'Transient OW', 'Timing',
        'MC mean', 'p50', 'p95'].map(name => <th key={name}>{name}</th>)}</tr></thead>
      <tbody>{strategies.map(s => {
        const r = result.strategies[s], d = r.distribution
        const values = [r.isBps, r.permanentCost * bps, (r.temporaryAndSpreadCost - r.transientCost) * bps,
          r.transientCost * bps, r.timingNoiseCost * bps, d.meanBps, d.p50Bps, d.p95Bps]
        return <tr key={s} className={active === s ? 'selected' : ''}>
          <th scope="row" style={{ color: style[s].color }}>{style[s].name}</th>
          {values.map((value, i) => <td key={i}>{value.toFixed(2)}</td>)}
        </tr>
      })}</tbody>
    </table></div>
    <p>Positive IS is a cost. The first four components sum to total IS before rounding. OW carry is shown separately.</p>
  </section>
}

export function Lab3Execution({ p, set }: LabProps<3>) {
  const { seed, preset, strategy, params } = p
  const config = useMemo(() => ({ ...presets[preset].config, ...params, seed }), [params, preset, seed])
  const sim = useWorkerSim('lab3', config)
  const eta = effectiveEta(params)
  const result = eta > 0 ? sim.data : null
  const displayed = useResultConfig(config, sim.data)
  const clock = usePlayback(result ? displayed.duration : config.duration, sim.status !== 'ready')
  function change(patch: Partial<typeof params>) {
    set({ ...p, params: { ...params, ...patch } })
  }
  function slider(key: keyof typeof executionRanges, label: string, unit?: string) {
    const [min, max, step] = executionRanges[key]
    return <Slider {...{ label, unit, min, max, step }} value={params[key]} change={x => change({ [key]: x })} />
  }
  const risk = params.riskAversion
  return <>
    <Toolbar presets={presets} state={p} snapshot={sim.status === 'ready' && result ? { lab: 3, result, config } : null}
      select={i => { clock.seek(0); set(executionState(i)) }} changeSeed={seed => set({ ...p, seed })}
      run={() => { clock.seek(0); change({}) }} />
    <div className="layout">
      <aside>
        <ParameterPanel>
          <div className="segment horizon">{(['SELL', 'BUY'] as const).map(side =>
            <button key={side} aria-pressed={params.side === side} onClick={() => change({ side })}>{side}</button>)}</div>
          {slider('targetQty', 'Parent order Q', ' sh')}
          {slider('duration', 'Horizon T', ' s')}
          {slider('slices', 'Slices N')}
          <label className="slider">
            <span className="row">Risk aversion λᴬᶜ<output>{risk ? risk.toExponential(2) : '0'}</output></span>
            <input type="range" aria-label="Risk aversion λ AC" aria-valuetext={String(risk)}
              min={0} max={501} step={1} value={risk ? 1 + 100 * (6 + Math.log10(risk)) : 0}
              onChange={e => {
                const i = +e.target.value
                change({ riskAversion: i ? Number((10 ** (-6 + (i - 1) / 100)).toPrecision(10)) : 0 })
              }} />
            <small>0 · risk neutral / 10⁻⁶ to 10⁻¹ · log scale</small>
          </label>
          {slider('sigma', 'Volatility σ', ' ticks/√s')}
          {slider('gammaPerm', 'Permanent γ')}
          {slider('etaTemp', 'Temporary η')}
          <div className="row"><small>τ = {(config.duration / config.slices).toFixed(3)} s</small>
            <code className={eta > 0 ? 'bid' : 'ask'}>η̃ = {+eta.toPrecision(4)}</code></div>
          {slider('resilienceRate', 'Resilience ρ', ' / s')}
          {slider('transientImpact', 'OW carry κ')}
          <small>κ in ticks/share · impact across slices</small>
          {slider('povRate', 'POV participation ρ')}
        </ParameterPanel>
        <section className="card model">
          <h2>Almgren–Chriss</h2>
          <Equation tex={String.raw`x_k^*=Q\frac{\sinh((N-k)u)}{\sinh(Nu)}`} />
          <Equation tex={String.raw`\cosh u=1+\frac{\lambda_{AC}\sigma^2\tau^2}{2\tilde\eta}`} />
          <Equation tex={String.raw`\mathrm{IS}=C_{perm}+C_{temp+spr}+C_{OW}+C_{time}`} />
          <p>At λ = 0 the limit is TWAP. Higher risk aversion moves trades earlier to reduce exposure to price noise.</p>
        </section>
      </aside>
      <div className="panels">
        {eta <= 0 ? <section className="card warn" role="alert">
          Require η̃ = η − γ T / (2N) &gt; 0 for a convex cost. Increase η or N, or reduce γ or T.
        </section> : <Transport clock={clock} {...sim} />}
        {result && <>
          <section className="card plot">
            <div className="row"><h2><Layers size={17} />Remaining inventory</h2>
              <Legend items={strategies.map(s => [style[s].name, style[s].color])} /></div>
            <Chart label="Remaining shares by slice" height={211} clock={clock}
              paint={plot => inventory(plot, result, displayed)} />
          </section>
          <section className="card plot">
            <div className="row"><h2><Activity size={17} />Market impact</h2>
              <select aria-label="Inspect strategy" value={strategy}
                onChange={e => set({ ...p, strategy: e.target.value as ExecutionStrategy })}>
                {strategies.map(s => <option key={s} value={s}>{style[s].name}</option>)}
              </select></div>
            <p>Trades occur at slice open. The fundamental moves at slice close.</p>
            <Legend items={[[ 'Fundamental', color.ink ], ['Permanent mid', color.blue],
              ['Mid + OW recovery', color.bid], ['Execution price', color.amber]]} />
            <Chart label="Execution prices and impact in ticks" height={223} clock={clock}
              paint={plot => impactPath(plot, result, displayed, strategy)} />
          </section>
          <section className="card plot">
            <div className="row"><h2><ChartNoAxesCombined size={17} />Efficient frontier & IS distribution</h2>
              <small>{style[strategy].name} · {displayed.mcPaths} paths</small></div>
            <p>The continuous A–C frontier and integer strategy markers exclude OW. Monte Carlo includes OW.
              Dashed lines mark p50 and p95.</p>
            <div className="frontier"><Chart label="Expected cost vs risk and Monte Carlo shortfall"
              height={255} clock={clock} live={false} timeline={false} paint={plot => riskChart(plot, result, strategy)} /></div>
          </section>
          <Costs result={result} config={displayed} active={strategy} />
        </>}
      </div>
    </div>
  </>
}
