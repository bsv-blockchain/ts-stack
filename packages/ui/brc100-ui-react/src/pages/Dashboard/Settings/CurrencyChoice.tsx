import { Box, Button, Typography } from '@mui/material'

const currencies = {
  BSV: 'Bitcoin SV',
  SATS: 'Satoshis',
  USD: 'US dollars',
  EUR: 'Euros',
  GBP: 'British pounds'
}
export type Currency = keyof typeof currencies

export function supportsCurrency(value: string): value is Currency {
  return Object.hasOwn(currencies, value)
}

type Props = {
  selected: string
  disabled: boolean
  onSelect: (currency: Currency) => void
}

export function CurrencyChoice({ selected, disabled, onSelect }: Readonly<Props>) {
  const title = 'Default currency'
  return (
    <Box role="group" aria-label={title}>
      <Typography component="h2" variant="h4" gutterBottom>
        {title}
      </Typography>
      {!supportsCurrency(selected) && (
        <Typography role="status" sx={{ mb: 2 }}>
          Choose your currency again. For British pounds, select GBP.
        </Typography>
      )}
      <Box
        sx={{
          display: 'grid',
          gap: 1,
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 7rem), 1fr))'
        }}
      >
        {Object.entries(currencies).map(([currency, name]) => (
          <Button
            key={currency}
            variant={selected === currency ? 'contained' : 'outlined'}
            aria-pressed={selected === currency}
            disabled={disabled}
            onClick={() => onSelect(currency as Currency)}
            sx={{
              minHeight: 64,
              minWidth: 0,
              px: 1,
              flexDirection: 'column',
              textTransform: 'none',
              overflowWrap: 'anywhere'
            }}
          >
            <strong>{currency}</strong>
            <Typography component="span" variant="body2">
              {name}
            </Typography>
          </Button>
        ))}
      </Box>
    </Box>
  )
}
