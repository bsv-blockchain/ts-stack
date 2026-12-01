import { useState, useEffect, useMemo } from 'react'
import { CurrencyConverter } from '@bsv/amountinator'
import { FormatOptions, normalizeDisplayAmount } from '../utils/amountDisplayFormatting'

const useCurrencyDisplay = (amount: string | number, formatOptions?: FormatOptions) => {
  const [displayAmount, setDisplayAmount] = useState<string>('')
  const [isInitialized, setIsInitialized] = useState<boolean>(false)
  const [error, setError] = useState<Error | null>(null)
  const currencyConverter = useMemo(() => new CurrencyConverter(), [])

  useEffect(() => {
    let active = true
    const initialize = async () => {
      try {
        await currencyConverter.initialize()
        if (active) setIsInitialized(true)
      } catch (err) {
        if (active) setError(err as Error)
      }
    }

    void initialize()

    return () => {
      active = false
      currencyConverter.dispose()
    }
  }, [currencyConverter])

  useEffect(() => {
    if (!isInitialized) return
    let active = true
    void normalizeDisplayAmount(currencyConverter, amount, formatOptions)
      .then(result => {
        if (active) setDisplayAmount(result.formattedAmount)
      })
      .catch(err => {
        if (active) setError(err as Error)
      })
    return () => {
      active = false
    }
  }, [amount, formatOptions, isInitialized, currencyConverter])

  return { displayAmount, error }
}
export default useCurrencyDisplay
