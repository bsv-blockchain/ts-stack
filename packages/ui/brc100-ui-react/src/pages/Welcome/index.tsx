import { useState, useContext } from 'react'
import { Typography, Button, LinearProgress, Stack } from '@mui/material'
import { useHistory } from 'react-router-dom'
import { toast } from 'react-toastify'
import { WalletContext } from '../../WalletContext'
import { CurrencyChoice, supportsCurrency } from '../Dashboard/Settings/CurrencyChoice'

export default function Welcome() {
  const { settings, updateSettings } = useContext(WalletContext)
  const history = useHistory()
  const [saving, setSaving] = useState(false)
  const [theme, setTheme] = useState(settings?.theme?.mode ?? 'light')
  const [currency, setCurrency] = useState((settings?.currency || 'USD').toUpperCase())

  async function showDashboard() {
    if (saving || !supportsCurrency(currency)) return
    try {
      setSaving(true)
      await updateSettings({ ...settings, theme: { mode: theme }, currency })
      history.push('/dashboard')
    } catch {
      toast.error('Couldn’t save your preferences. Try again.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Stack spacing={3} sx={{ maxWidth: 800, mx: 'auto', p: 2, overflowWrap: 'anywhere' }}>
      <Typography variant="h1">Set up your wallet</Typography>
      <CurrencyChoice selected={currency} disabled={saving} onSelect={setCurrency} />
      <div>
        <Typography component="h2" variant="h4" gutterBottom>
          Theme
        </Typography>
        <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap">
          {['light', 'dark', 'system'].map(option => (
            <Button
              key={option}
              variant={theme === option ? 'contained' : 'outlined'}
              disabled={saving}
              aria-pressed={theme === option}
              onClick={() => setTheme(option)}
              sx={{ minHeight: 44, textTransform: 'capitalize' }}
            >
              {option}
            </Button>
          ))}
        </Stack>
      </div>
      {saving ? (
        <LinearProgress aria-label="Saving preferences" />
      ) : (
        <Button
          disabled={!supportsCurrency(currency)}
          variant="contained"
          size="large"
          onClick={showDashboard}
        >
          View Dashboard
        </Button>
      )}
    </Stack>
  )
}
