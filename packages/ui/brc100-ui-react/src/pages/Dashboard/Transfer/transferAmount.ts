type Rates = {
  satoshisPerUSD: number
  eurPerUSD: number
  gbpPerUSD: number
  whenUpdated: Date | null
}

const maxSats = 2_100_000_000_000_000n
const rateLifetime = 5 * 60 * 1000

export function paymentUnits(currency: string | undefined, network: string, rates: Rates) {
  const preferred = (currency ?? 'SATS').toUpperCase()
  const test = network === 'testnet'
  const fiatPreference = ['USD', 'EUR', 'GBP'].includes(preferred)
  const supported = fiatPreference || preferred === 'BSV' || preferred === 'SATS'
  const unit = test && fiatPreference ? 'SATS' : preferred
  const fiat = !test && fiatPreference
  let precision = fiat ? 2 : 0
  if (unit === 'BSV') precision = 8
  const label = (test ? 'test ' : '') + (unit === 'SATS' ? 'sats' : unit)
  let perDollar = 1
  if (unit === 'EUR') perDollar = rates.eurPerUSD
  if (unit === 'GBP') perDollar = rates.gbpPerUSD
  const updated = rates.whenUpdated?.getTime() ?? 0
  const rate = fiat
    ? { sats: rates.satoshisPerUSD, perDollar, updated, expires: updated + rateLifetime }
    : undefined
  const key = JSON.stringify([network, preferred, rate])
  return { unit, label, precision, rate, key, supported }
}

type Units = ReturnType<typeof paymentUnits>

export function validQuote(units: Units, now = Date.now()) {
  if (!units.rate) return true
  const { sats, perDollar, updated } = units.rate
  return (
    [sats, perDollar, updated].every(x => Number.isFinite(x) && x > 0) &&
    now >= updated &&
    now < units.rate.expires
  )
}

// Use the rate's decimal digits. Multiplying a binary float and rounding up can
// add a sat or overstate the requested value at the last supported decimal.
function ratio(rate: number) {
  const [coefficient, exponent = '0'] = rate.toString().split('e')
  const [whole, fraction = ''] = coefficient.split('.')
  const scale = Number(exponent) - fraction.length
  return {
    top: BigInt(whole + fraction) * 10n ** BigInt(Math.max(scale, 0)),
    bottom: 10n ** BigInt(Math.max(-scale, 0))
  }
}

function convertCents(cents: bigint, rate: NonNullable<Units['rate']>) {
  const sats = ratio(rate.sats)
  const currency = ratio(rate.perDollar)
  const top = sats.top * currency.bottom
  const bottom = sats.bottom * currency.top * 100n
  const total = cents * top
  const whole = total / bottom
  // Never exceed the entered value. Require the whole sats to display back
  // to the same cent and reject an out-of-range amount before truncation.
  if (total > maxSats * bottom || whole === 0n || 2n * (total % bottom) > top) return undefined
  return Number(whole)
}

export function transferAmount(raw: string, units: Units, decimal: string) {
  const { precision, rate } = units
  if (!units.supported) return { error: 'Choose a supported currency in Settings.' }
  const help =
    precision === 0
      ? 'Enter whole sats without spaces or separators.'
      : 'Enter up to ' +
        precision +
        ' decimal places, like 1' +
        decimal +
        '25. Skip spaces and grouping.'
  if (raw === '' || raw.length > 24) return { error: help }
  const [whole, fraction, ...extra] = raw.split(decimal)
  if (
    extra.length ||
    !/^\d+$/.test(whole) ||
    (fraction !== undefined && (!/^\d+$/.test(fraction) || fraction.length > precision))
  )
    return { error: help }
  const minor = BigInt(whole + (fraction ?? '').padEnd(precision, '0'))
  if (minor === 0n) return { error: 'Enter an amount greater than zero.' }
  if (!rate)
    return minor > maxSats
      ? { error: 'Amount exceeds the maximum transfer.' }
      : { amount: Number(minor) }
  if (!validQuote(units))
    return {
      error: 'A current exchange rate is unavailable. Check again or choose BSV in Settings.'
    }
  const amount = convertCents(minor, rate)
  return amount === undefined
    ? { error: 'This amount can’t be sent in whole sats. Enter a different amount.' }
    : { amount }
}
