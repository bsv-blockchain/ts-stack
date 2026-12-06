import { hashSeed, mulberry32 } from './prng'

/**
 * Stated reference rate used only to turn the story into satoshis.
 * 1 BSV = 100,000,000 satoshis = 50 USD, so 1 USD = 2,000,000 satoshis.
 */
export const BSV_USD = 50
export const SATS_PER_BSV = 100_000_000
export const SATS_PER_USD = SATS_PER_BSV / BSV_USD

export const SIMULATED_DAYS = 90

export type MixId = 'micropayment-heavy' | 'everyday' | 'few-large'

export interface PaymentEvent {
  day: number
  kind: 'in' | 'out'
  label: string
  satoshis: number
  recipient: string
}

export function usdToSats(usd: number): number {
  return Math.round(usd * SATS_PER_USD)
}

function articleSats(rng: () => number): number {
  return 1 + Math.floor(rng() * 100)
}

function pushWeekly(events: PaymentEvent[], week: number, offset: number, event: Omit<PaymentEvent, 'day'>): void {
  const day = week * 7 + offset
  if (day >= 0 && day < SIMULATED_DAYS) events.push({ ...event, day })
}

export function buildMix(mix: MixId): PaymentEvent[] {
  const rng = mulberry32(hashSeed(`timeline/${mix}`))
  const events: PaymentEvent[] = []

  if (mix === 'everyday') {
    for (let month = 0; month < 3; month++) {
      events.push({
        day: month * 30,
        kind: 'in',
        label: 'monthly salary',
        satoshis: usdToSats(2000),
        recipient: 'employer'
      })
      events.push({
        day: month * 30 + 1,
        kind: 'out',
        label: 'monthly rent',
        satoshis: usdToSats(1000),
        recipient: 'landlord'
      })
    }
    events.push({ day: 45, kind: 'out', label: 'one large purchase', satoshis: usdToSats(250), recipient: 'merchant' })
    for (let week = 0; week < 13; week++) {
      pushWeekly(events, week, 2, { kind: 'out', label: 'daily coffee', satoshis: usdToSats(3.5), recipient: 'cafe' })
      pushWeekly(events, week, 4, { kind: 'out', label: 'daily coffee', satoshis: usdToSats(3.5), recipient: 'cafe' })
      pushWeekly(events, week, 6, { kind: 'out', label: 'daily coffee', satoshis: usdToSats(3.5), recipient: 'cafe' })
      pushWeekly(events, week, 3, { kind: 'out', label: 'groceries', satoshis: usdToSats(80), recipient: 'grocer' })
      if (week % 2 === 0) {
        pushWeekly(events, week, 5, {
          kind: 'out',
          label: 'beer with a friend',
          satoshis: usdToSats(6),
          recipient: 'friend'
        })
        pushWeekly(events, week, 4, {
          kind: 'in',
          label: 'small incoming payment',
          satoshis: usdToSats(2),
          recipient: 'friend'
        })
      }
      pushWeekly(events, week, 2, {
        kind: 'out',
        label: 'paywalled article',
        satoshis: articleSats(rng),
        recipient: 'publisher'
      })
      pushWeekly(events, week, 6, {
        kind: 'out',
        label: 'paywalled article',
        satoshis: articleSats(rng),
        recipient: 'publisher'
      })
    }
  } else if (mix === 'micropayment-heavy') {
    for (let month = 0; month < 3; month++) {
      events.push({
        day: month * 30,
        kind: 'in',
        label: 'monthly salary',
        satoshis: usdToSats(800),
        recipient: 'employer'
      })
      events.push({
        day: month * 30 + 1,
        kind: 'out',
        label: 'monthly rent',
        satoshis: usdToSats(400),
        recipient: 'landlord'
      })
      events.push({
        day: month * 30 + 20,
        kind: 'out',
        label: 'beer with a friend',
        satoshis: usdToSats(6),
        recipient: 'friend'
      })
    }
    for (let week = 0; week < 13; week++) {
      for (let offset = 0; offset < 6; offset++) {
        pushWeekly(events, week, offset, {
          kind: 'out',
          label: 'paywalled article',
          satoshis: articleSats(rng),
          recipient: 'publisher'
        })
      }
      pushWeekly(events, week, 3, { kind: 'out', label: 'daily coffee', satoshis: usdToSats(3.5), recipient: 'cafe' })
      pushWeekly(events, week, 5, {
        kind: 'in',
        label: 'small incoming payment',
        satoshis: usdToSats(1),
        recipient: 'friend'
      })
    }
  } else {
    for (let month = 0; month < 3; month++) {
      events.push({
        day: month * 30,
        kind: 'in',
        label: 'monthly salary',
        satoshis: usdToSats(2200),
        recipient: 'employer'
      })
      events.push({
        day: month * 30 + 1,
        kind: 'out',
        label: 'monthly rent',
        satoshis: usdToSats(1200),
        recipient: 'landlord'
      })
      events.push({
        day: month * 30 + 15,
        kind: 'out',
        label: 'groceries',
        satoshis: usdToSats(120),
        recipient: 'grocer'
      })
    }
    events.push({ day: 50, kind: 'out', label: 'one large purchase', satoshis: usdToSats(800), recipient: 'merchant' })
    events.push({ day: 10, kind: 'out', label: 'daily coffee', satoshis: usdToSats(3.5), recipient: 'cafe' })
    events.push({ day: 70, kind: 'out', label: 'daily coffee', satoshis: usdToSats(3.5), recipient: 'cafe' })
    events.push({
      day: 12,
      kind: 'out',
      label: 'paywalled article',
      satoshis: articleSats(rng),
      recipient: 'publisher'
    })
    events.push({
      day: 40,
      kind: 'out',
      label: 'paywalled article',
      satoshis: articleSats(rng),
      recipient: 'publisher'
    })
    events.push({ day: 22, kind: 'in', label: 'small incoming payment', satoshis: usdToSats(5), recipient: 'friend' })
  }

  events.sort((left, right) => {
    if (left.day !== right.day) return left.day - right.day
    if (left.kind !== right.kind) return left.kind === 'in' ? -1 : 1
    if (left.label !== right.label) return left.label < right.label ? -1 : 1
    return left.satoshis - right.satoshis
  })
  return events
}

export const MIXES: MixId[] = ['micropayment-heavy', 'everyday', 'few-large']

/** Fee rates in satoshis per kilobyte, matching the toolbox `sat/kb` model. 100 is the storage default. */
export const FEE_RATES = [1, 50, 100] as const

export const MID_FEE_RATE = 50
export const DEFAULT_MIX: MixId = 'everyday'
