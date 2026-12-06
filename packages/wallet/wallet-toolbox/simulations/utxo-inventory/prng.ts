/**
 * Deterministic PRNG for simulation seeds. The wallet still draws its own
 * change-output and vout randomness from the `randomVals` stream this produces.
 */

export function hashSeed(text: string): number {
  let hash = 2166136261
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

export function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

/** Values in [0, 1), suitable for wallet-toolbox `randomVals`. */
export function randomBlock(rng: () => number, count: number): number[] {
  const values: number[] = []
  for (let index = 0; index < count; index++) values.push(rng())
  return values
}
