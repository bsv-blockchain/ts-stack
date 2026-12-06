import { SATS_PER_USD } from './timeline'

/**
 * `createAction` asks for shuffled output positions unless the caller passes
 * `randomizeOutputs: false`. The default is true.
 *
 * - packages/sdk/src/wallet/validationHelpers.ts:686 sets `randomizeOutputs` with `defaultTrue`.
 * - packages/wallet/wallet-toolbox/src/storage/methods/createAction.ts:755 applies that flag
 *   after payment outputs and change outputs have been appended.
 * - packages/wallet/wallet-toolbox/src/storage/methods/actionPlanning.ts:96 `randomizeOutputVouts`
 *   reassigns vouts with a Fisher-Yates shuffle.
 *
 * The simulation does not pass `randomizeOutputs: false`, so it uses this default.
 */
export const OUTPUT_ORDER = {
  shuffled: true,
  citations: [
    'packages/sdk/src/wallet/validationHelpers.ts:686 randomizeOutputs defaultTrue',
    'packages/wallet/wallet-toolbox/src/storage/methods/createAction.ts:755 randomizePlannedOutputVouts',
    'packages/wallet/wallet-toolbox/src/storage/methods/actionPlanning.ts:96 randomizeOutputVouts'
  ]
} as const

/** Published default basket minimum. An output in [target, 2×target] counts as near that denomination. */
export const DENOMINATION_SATOSHIS = 5_000

/** One US cent at the simulation's 50 USD per BSV reference rate. */
export const SATS_PER_CENT = SATS_PER_USD / 100

export const HEURISTIC_NAMES = [
  'round',
  'largest-is-change',
  'unnecessary-input',
  'output-position',
  'denomination',
  'combined'
] as const

export type HeuristicName = (typeof HEURISTIC_NAMES)[number]

export interface ChainTx {
  kind: 'in' | 'out'
  label: string
  inputValues: number[]
  outputValues: number[]
  paymentOutputIndex: number
}

export interface Guess {
  candidates: number[]
  guess: number | null
}

export interface HeuristicScore {
  heuristic: HeuristicName
  transactions: number
  correct: number
  abstained: number
  correctRate: number
  abstainRate: number
  meanCandidateSize: number
  meanEntropyBits: number
  randomCorrectRate: number
  randomEntropyBits: number
}

export interface SegmentScore {
  segment: string
  role: 'outgoing' | 'incoming-recipient'
  scores: HeuristicScore[]
}

export interface PrivacyReport {
  outputOrder: typeof OUTPUT_ORDER
  denominationSatoshis: number
  combinedRule: string
  byScenario: Array<{
    config: string
    mix: string
    feeRate: number
    outgoing: HeuristicScore[]
    incoming: HeuristicScore[]
    segments: SegmentScore[]
  }>
}

interface TxScore {
  heuristic: HeuristicName
  correct: boolean
  abstained: boolean
  candidateSize: number
  entropyBits: number
  randomCorrectRate: number
  randomEntropyBits: number
  segment: string
  role: 'outgoing' | 'incoming-recipient'
}

function indexes(count: number): number[] {
  return Array.from({ length: count }, (_, index) => index)
}

function uniqueGuess(candidates: number[]): Guess {
  const sorted = [...candidates].sort((left, right) => left - right)
  return { candidates: sorted, guess: sorted.length === 1 ? sorted[0] : null }
}

function isRoundFiat(value: number): boolean {
  return value >= SATS_PER_CENT && value % SATS_PER_CENT === 0
}

function isRoundSats(value: number): boolean {
  if (!Number.isInteger(value) || value < 1_000) return false
  let zeros = 0
  let rest = value
  while (rest % 10 === 0) {
    rest /= 10
    zeros += 1
  }
  return zeros >= 3
}

/** Outputs whose value is a round satoshi amount or an exact cent at the reference rate. */
export function roundCandidates(outputValues: number[]): Guess {
  const candidates = outputValues.flatMap((value, index) => (isRoundFiat(value) || isRoundSats(value) ? [index] : []))
  return uniqueGuess(candidates)
}

/** Largest output is treated as change, so every other output is a payment candidate. */
export function largestIsChangeCandidates(outputValues: number[]): Guess {
  if (outputValues.length === 0) return { candidates: [], guess: null }
  const max = Math.max(...outputValues)
  const largest = outputValues.flatMap((value, index) => (value === max ? [index] : []))
  if (largest.length !== 1) return uniqueGuess(indexes(outputValues.length))
  return uniqueGuess(indexes(outputValues.length).filter(index => index !== largest[0]))
}

/**
 * An output is a payment candidate when one input is individually large enough to cover it.
 * Several such outputs leave the heuristic undecided.
 */
export function unnecessaryInputCandidates(inputValues: number[], outputValues: number[]): Guess {
  const candidates = outputValues.flatMap((value, index) => (inputValues.some(input => input >= value) ? [index] : []))
  return uniqueGuess(candidates.length === 0 ? indexes(outputValues.length) : candidates)
}

/** Position guess used by an observer who assumes the payment was left at vout 0. */
export function outputPositionCandidates(outputValues: number[]): Guess {
  if (outputValues.length === 0) return { candidates: [], guess: null }
  return { candidates: [0], guess: 0 }
}

/** Outputs outside the published change-denomination band are payment candidates. */
export function denominationCandidates(outputValues: number[]): Guess {
  const near = (value: number): boolean => value >= DENOMINATION_SATOSHIS && value <= DENOMINATION_SATOSHIS * 2
  const candidates = outputValues.flatMap((value, index) => (near(value) ? [] : [index]))
  return uniqueGuess(candidates.length === 0 ? indexes(outputValues.length) : candidates)
}

/**
 * Priority vote. The first decisive heuristic wins.
 * Output position is omitted: the toolbox shuffles vouts, so position is not evidence.
 */
export const COMBINED_RULE =
  'First unique guess among round, denomination, unnecessary-input, then largest-is-change. Abstain when none of those is unique. Output position is ignored because vouts are shuffled.'

const COMBINED_PRIORITY = ['round', 'denomination', 'unnecessary-input', 'largest-is-change'] as const

export function combinedGuess(outputValues: number[], guesses: Record<HeuristicName, Guess>): Guess {
  for (const name of COMBINED_PRIORITY) {
    if (guesses[name].guess != null) return { candidates: [guesses[name].guess], guess: guesses[name].guess }
  }
  const sets = COMBINED_PRIORITY.map(name => guesses[name].candidates).filter(candidates => candidates.length > 0)
  sets.sort((left, right) => left.length - right.length)
  const smallest = sets[0]
  return { candidates: smallest ?? indexes(outputValues.length), guess: null }
}

export function guessesFor(tx: ChainTx): Record<HeuristicName, Guess> {
  const round = roundCandidates(tx.outputValues)
  const largest = largestIsChangeCandidates(tx.outputValues)
  const unnecessary = unnecessaryInputCandidates(tx.inputValues, tx.outputValues)
  const position = outputPositionCandidates(tx.outputValues)
  const denomination = denominationCandidates(tx.outputValues)
  const partial = {
    round,
    'largest-is-change': largest,
    'unnecessary-input': unnecessary,
    'output-position': position,
    denomination,
    combined: { candidates: indexes(tx.outputValues.length), guess: null }
  }
  partial.combined = combinedGuess(tx.outputValues, partial)
  return partial
}

export function segmentFor(label: string): string {
  if (label === 'paywalled article') return 'micropayments'
  if (label === 'beer with a friend') return 'beer'
  if (label === 'daily coffee') return 'coffee'
  if (label === 'groceries') return 'groceries'
  if (label === 'monthly rent') return 'rent'
  if (label === 'one large purchase') return 'big purchase'
  if (label === 'monthly salary') return 'salary'
  if (label === 'small incoming payment') return 'small incoming'
  return label
}

function entropyBits(size: number): number {
  if (size <= 1) return 0
  return Math.log2(size)
}

function scoreOne(tx: ChainTx, heuristic: HeuristicName, guess: Guess): TxScore {
  const outputCount = Math.max(1, tx.outputValues.length)
  const abstained = guess.guess == null
  const candidateSize = abstained ? Math.max(guess.candidates.length, 1) : 1
  return {
    heuristic,
    correct: guess.guess === tx.paymentOutputIndex,
    abstained,
    candidateSize,
    entropyBits: round6(entropyBits(candidateSize)),
    randomCorrectRate: round6(1 / outputCount),
    randomEntropyBits: round6(entropyBits(outputCount)),
    segment: segmentFor(tx.label),
    role: tx.kind === 'out' ? 'outgoing' : 'incoming-recipient'
  }
}

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000
}

function round2(value: number): number {
  return Math.round(value * 100) / 100
}

function aggregate(scores: TxScore[], heuristic: HeuristicName): HeuristicScore {
  const rows = scores.filter(score => score.heuristic === heuristic)
  const transactions = rows.length
  const correct = rows.filter(score => score.correct).length
  const abstained = rows.filter(score => score.abstained).length
  const mean = (values: number[]): number =>
    values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length
  return {
    heuristic,
    transactions,
    correct,
    abstained,
    correctRate: transactions === 0 ? 0 : round6(correct / transactions),
    abstainRate: transactions === 0 ? 0 : round6(abstained / transactions),
    meanCandidateSize: round2(mean(rows.map(score => score.candidateSize))),
    meanEntropyBits: round6(mean(rows.map(score => score.entropyBits))),
    randomCorrectRate: round6(mean(rows.map(score => score.randomCorrectRate))),
    randomEntropyBits: round6(mean(rows.map(score => score.randomEntropyBits)))
  }
}

export function scoreTransactions(transactions: ChainTx[]): {
  outgoing: HeuristicScore[]
  incoming: HeuristicScore[]
  segments: SegmentScore[]
} {
  const scored = transactions.flatMap(tx => {
    const guesses = guessesFor(tx)
    return HEURISTIC_NAMES.map(heuristic => scoreOne(tx, heuristic, guesses[heuristic]))
  })
  const outgoingRows = scored.filter(score => score.role === 'outgoing')
  const incomingRows = scored.filter(score => score.role === 'incoming-recipient')
  const segments = [...new Set(outgoingRows.map(score => score.segment))].sort((left, right) =>
    left.localeCompare(right)
  )
  return {
    outgoing: HEURISTIC_NAMES.map(heuristic => aggregate(outgoingRows, heuristic)),
    incoming: HEURISTIC_NAMES.map(heuristic => aggregate(incomingRows, heuristic)),
    segments: segments.map(segment => ({
      segment,
      role: 'outgoing' as const,
      scores: HEURISTIC_NAMES.map(heuristic =>
        aggregate(
          outgoingRows.filter(score => score.segment === segment),
          heuristic
        )
      )
    }))
  }
}
