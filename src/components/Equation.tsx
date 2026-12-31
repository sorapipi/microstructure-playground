import { lazy, memo, Suspense } from 'react'
import 'katex/dist/katex.min.css'

type Props = { tex: string }
const Formula = lazy(async () => {
  const { default: katex } = await import('katex')
  return { default: ({ tex }: Props) =>
    <div className="equation" dangerouslySetInnerHTML={{
      __html: katex.renderToString(tex, { displayMode: true, trust: false }),
    }} /> }
})

export const Equation = memo(function Equation({ tex }: Props) {
  return <Suspense fallback={<small>Loading equation…</small>}><Formula tex={tex} /></Suspense>
})
