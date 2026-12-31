const RANGE = 2 ** 32

/** SplitMix32. Seeds are reduced modulo 2^32. */
export class Prng {
  private state: number

  constructor(seed: number) {
    if (!Number.isSafeInteger(seed)) throw new RangeError('Expected an integer seed')
    this.state = seed >>> 0
  }

  clone(): Prng {
    return new Prng(this.state)
  }

  private word(): number {
    this.state = (this.state + 0x9e3779b9) >>> 0
    let x = this.state
    x = Math.imul(x ^ (x >>> 16), 0x21f0aaad)
    x = Math.imul(x ^ (x >>> 15), 0x735a2d97)
    return (x ^ (x >>> 15)) >>> 0
  }

  nextFloat(): number {
    return this.word() / RANGE
  }

  nextOpenFloat(): number {
    return (this.word() + 0.5) / RANGE
  }

  nextExp(rate: number): number {
    if (!Number.isFinite(rate) || rate <= 0) throw new RangeError('Expected a positive finite rate')
    return -Math.log(this.nextOpenFloat()) / rate
  }

  nextNormal(): number {
    return Math.sqrt(-2 * Math.log(this.nextOpenFloat())) * Math.cos(2 * Math.PI * this.nextFloat())
  }

  nextInt(min: number, maxInclusive: number): number {
    const width = maxInclusive - min + 1
    if (!Number.isSafeInteger(min) || !Number.isSafeInteger(maxInclusive) || width < 1 || width > RANGE) {
      throw new RangeError('Expected an integer interval spanning at most 2^32 values')
    }
    const bound = RANGE - RANGE % width
    let x = this.word()
    while (x >= bound) x = this.word()
    return min + x % width
  }

  /** Number of failures before the first success, starting at zero. */
  nextGeometric(p: number): number {
    if (!(p > 0 && p <= 1)) throw new RangeError('Expected 0 < p <= 1')
    return p === 1 ? 0 : Math.floor(Math.log(this.nextOpenFloat()) / Math.log1p(-p))
  }
}
