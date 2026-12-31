import { useEffect, useState } from 'react'
import { Header } from './components/Header'
import { EcosystemFooter } from './components/EcosystemFooter'
import { Lab1OrderBook } from './labs/Lab1OrderBook'
import { Lab2MarketMaking } from './labs/Lab2MarketMaking'
import { Lab3Execution } from './labs/Lab3Execution'
import { Lab4Diagnostics, type LocalCsv } from './labs/Lab4Diagnostics'
import { decodeUrlState, bookState, makerState, executionState, diagnosticState } from './state/urlState'

export default function App() {
  const [initial] = useState(() => decodeUrlState(location.hash))
  const [lab, setLab] = useState(initial.lab - 1)
  // Keep only settings and local input here. Switching tabs disposes the active
  // lab's playback, canvas observers and worker along with the component.
  const [book, setBook] = useState(() => initial.lab === 1 ? initial : bookState())
  const [maker, setMaker] = useState(() => initial.lab === 2 ? initial : makerState())
  const [execution, setExecution] = useState(() => initial.lab === 3 ? initial : executionState())
  const [diagnostics, setDiagnostics] = useState(() => initial.lab === 4 ? initial : diagnosticState())
  const [file, setFile] = useState<LocalCsv | null>(null)
  // Opening another link in this tab changes only the fragment, without a reload.
  // Share uses replaceState, which does not fire hashchange.
  useEffect(() => {
    function open() {
      if (!location.hash.startsWith('#s=')) return
      const next = decodeUrlState(location.hash)
      if (next.lab === 1) setBook(next)
      else if (next.lab === 2) setMaker(next)
      else if (next.lab === 3) setExecution(next)
      else setDiagnostics(next)
      setLab(next.lab - 1)
    }
    window.addEventListener('hashchange', open)
    return () => window.removeEventListener('hashchange', open)
  }, [])
  return <>
    <Header active={lab} onChange={setLab} />
    <main className="wrap">
      {lab === 0 && <Lab1OrderBook p={book} set={setBook} />}
      {lab === 1 && <Lab2MarketMaking p={maker} set={setMaker} />}
      {lab === 2 && <Lab3Execution p={execution} set={setExecution} />}
      {lab === 3 && <Lab4Diagnostics p={diagnostics} set={setDiagnostics} file={file} setFile={setFile} />}
    </main>
    <EcosystemFooter />
  </>
}
