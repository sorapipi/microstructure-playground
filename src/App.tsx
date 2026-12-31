import { useState } from 'react'
import { Header, labs } from './components/Header'
import { EcosystemFooter } from './components/EcosystemFooter'
import { Lab1OrderBook } from './labs/Lab1OrderBook'
import { Lab2MarketMaking } from './labs/Lab2MarketMaking'

export default function App() {
  const [lab, setLab] = useState(0)
  return <>
    <Header active={lab} onChange={setLab} />
    <main className="wrap">
      {lab === 0 ? <Lab1OrderBook /> : lab === 1 ? <Lab2MarketMaking /> :
        <section className="card preview">
          <small>LAB 0{lab + 1} · M4 PREVIEW</small>
          <h1>{labs[lab][1]}</h1>
          <p>{lab === 2 ? 'Compare execution schedules across the cost and risk frontier.' :
            'Explore order flow, returns and price impact with a local CSV replay.'}</p>
          <p>The engine is available. Interactive controls and charts arrive in M4.</p>
          <button className="primary" onClick={() => setLab(0)}>Open the order book</button>
        </section>}
    </main>
    <EcosystemFooter />
  </>
}
