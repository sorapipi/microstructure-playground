import { Activity } from 'lucide-react'
import { runLab1Cascade } from './engine/lab1Cascade'
import { LAB1_PRESETS } from './engine/presets'

const preset = LAB1_PRESETS[0]
const { frames } = runLab1Cascade({ ...preset.config, duration: 5, fps: 1, depthLevels: 5 })
const frame = frames[frames.length - 1]
const peak = Math.max(...[...frame.bids, ...frame.asks].map(level => level.qty))

export default function App() {
  return (
    <main className="mx-auto max-w-3xl px-5 py-12 sm:py-20">
      <header className="flex items-center gap-3 font-semibold">
        <img src="./mark.svg" width="36" height="36" alt="" />
        Microstructure Playground
      </header>
      <section className="mt-12 rounded-2xl border border-teal-950/10 bg-white p-5 shadow-sm sm:p-8">
        <p className="flex items-center gap-2 font-mono text-xs uppercase tracking-wider text-teal-700">
          <Activity size={16} /> Lab 01 / L3 depth
        </p>
        <h1 className="my-3 text-2xl font-semibold tracking-tight sm:text-3xl">{preset.name}</h1>
        <p className="text-sm text-slate-600">
          Snapshot at {frame.timestamp.toFixed(2)} s · {frame.eventCount} events · Seed {preset.config.seed}
        </p>
        <div className="mt-7 grid grid-cols-2 gap-3 font-mono text-sm sm:gap-6">
          {([frame.bids, frame.asks]).map((levels, i) => (
            <div key={i}>
              <div className="mb-3 flex justify-between text-xs text-slate-500">
                <span>{i ? 'Ask' : 'Bid'} (tick)</span><span>Qty</span>
              </div>
              {levels.map(level => (
                <div key={level.priceTick} className="relative mb-1 flex justify-between px-2 py-2">
                  <span className={`absolute inset-y-0 right-0 ${i ? 'bg-orange-100' : 'bg-teal-100'}`}
                    style={{ width: 100 * level.qty / peak + '%' }} />
                  <span className="relative">{level.priceTick}</span>
                  <span className="relative font-semibold">{level.qty}</span>
                </div>
              ))}
            </div>
          ))}
        </div>
      </section>
    </main>
  )
}
