import { useRef } from 'react'
import { BookOpen, ArrowUpRight, X } from 'lucide-react'
import { pointProcess, streamhawkes } from './EcosystemFooter'

export const labs = [
  ['Order book', 'L3 Order Book & Cascades'],
  ['Market making', 'Market Making & Adverse Selection'],
  ['Execution', 'Optimal Execution Frontier'],
  ['Diagnostics', 'Stylized Facts & CSV Replay'],
]

export function Header({ active, onChange }: { active: number; onChange: (i: number) => void }) {
  const guide = useRef<HTMLDialogElement>(null)
  return <header>
    <div className="wrap mast">
      <div className="brand"><img src="./mark.svg" alt="" width="33" height="33" />Microstructure Playground</div>
      <nav aria-label="Labs">{labs.map(([short, full], i) =>
        <button key={short} aria-current={i === active ? 'page' : undefined}
          onClick={() => onChange(i)} title={full} aria-label={i + 1 + ' · ' + full}>
          <b>{i + 1}</b>{short}
        </button>)}</nav>
      <div className="links">
        <button onClick={() => guide.current?.showModal()}><BookOpen size={16} /> Guide</button>
        <a href={pointProcess} title="Point Process Playground">Ecosystem <ArrowUpRight size={15} /></a>
      </div>
    </div>
    <dialog ref={guide} aria-labelledby="guide">
      <div className="row"><h2 id="guide">Reading the market</h2>
        <button aria-label="Close guide" onClick={() => guide.current?.close()}><X size={18} /></button></div>
      <h3>01 · Price and time priority</h3>
      <p>Limit orders queue by price, then arrival time. A market buy lifts the lowest ask. A sell walks down the bids.
        The depth steps accumulate resting quantity. The FIFO marker tracks the volume ahead of one order.</p>
      <h3>02 · Six interacting flows</h3>
      <p>Limit orders, cancellations and market orders each have two sides. A pulse increases its own arrival
        rate and can excite other channels. Excitation decays at rate β. A branching matrix with spectral
        radius below one gives stationary flow.</p>
      <p>Drag a timeline to pick a time, inject a sweep or a cancellation storm, then play through the response.
        Reuse the seed for a repeatable path. Clear Shocks also removes preset pulses.</p>
      <h3>03 · Inventory and toxic flow</h3>
      <p>Both makers face the same external tape. The naive maker quotes a fixed half-spread.
        Avellaneda–Stoikov shifts its reservation price against inventory. Total PnL combines spread capture
        and inventory drag. Negative markout means price moved against the fill.</p>
      <p>VPIN measures volume imbalance across trade buckets. Amber starts at 0.5 and red at 0.75.
        OFI tracks signed changes at the best quotes. Prices and PnL are in ticks, time in seconds.</p>
      <h3>04 · Execution risk</h3>
      <p>Compare a sweep with time-weighted, volume participation and optimal schedules.
        Select a strategy to inspect its impact and shortfall. Each slice trades at the open and
        carries residual impact into the next slice.</p>
      <h3>05 · Diagnostics</h3>
      <p>Use a seeded stream or open a local CSV. A shaded band gives a 95% reference for sign
        correlations. Compare the tails with a Gaussian and positive gaps with an exponential.
        Shared links never contain your file.</p>
      <a href={streamhawkes}>Explore streamhawkes <ArrowUpRight size={14} /></a>
    </dialog>
  </header>
}
