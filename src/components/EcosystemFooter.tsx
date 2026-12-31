import { ArrowUpRight } from 'lucide-react'

export const pointProcess = 'https://sorapipi.github.io/point-process-playground/'
export const streamhawkes = 'https://github.com/sorapipi/streamhawkes'

export function EcosystemFooter() {
  return <footer className="wrap">
    <span>Microstructure Playground</span>
    <a href={pointProcess}>Point Process Playground <ArrowUpRight size={14} /></a>
    <a href={streamhawkes}>streamhawkes <ArrowUpRight size={14} /></a>
    <code>pip install streamhawkes</code>
  </footer>
}
