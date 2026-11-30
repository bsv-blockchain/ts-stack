import React, { useState, useCallback, useEffect, useId, useMemo } from 'react'
import FormControl from '@mui/material/FormControl'
import InputLabel from '@mui/material/InputLabel'
import OutlinedInput from '@mui/material/OutlinedInput'
import InputAdornment from '@mui/material/InputAdornment'
import { CurrencyConverter } from '@bsv/amountinator'

interface AmountInputFieldProps {
  onSatoshisChange: (satoshis: number | null) => void
}

const AmountInputField = ({ onSatoshisChange }: AmountInputFieldProps) => {
  const inputId = useId()
  const [amount, setAmount] = useState('')
  const [currencySymbol, setCurrencySymbol] = useState('$')
  const currencyConverter = useMemo(() => new CurrencyConverter(), [])

  useEffect(() => {
    let active = true
    void currencyConverter
      .initialize()
      .then(() => {
        if (active) setCurrencySymbol(currencyConverter.getCurrencySymbol())
      })
      .catch(error => console.error('Failed to initialize currency converter:', error))
    return () => {
      active = false
      currencyConverter.dispose()
    }
  }, [currencyConverter])

  const handleAmountChange = useCallback(
    async (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const input = event.target.value.replace(/[^0-9.]/g, '')

      setAmount(input)

      const numericAmount = Number(input)
      if (input === '' || !Number.isFinite(numericAmount)) {
        onSatoshisChange(null)
        return
      }

      const satoshis = await currencyConverter.convertToSatoshis(numericAmount)
      onSatoshisChange(satoshis)
    },
    [currencyConverter, onSatoshisChange]
  )

  return (
    <FormControl fullWidth>
      <InputLabel htmlFor={inputId}>Enter Amount</InputLabel>
      <OutlinedInput
        id={inputId}
        label="Enter Amount"
        value={amount}
        onChange={handleAmountChange}
        startAdornment={<InputAdornment position="start">{currencySymbol}</InputAdornment>}
        sx={{ backgroundColor: 'white' }}
      />
    </FormControl>
  )
}
export default AmountInputField
