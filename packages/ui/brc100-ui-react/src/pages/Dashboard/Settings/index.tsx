import { useState, useContext, useEffect } from 'react'
import { Typography, LinearProgress, Box, Paper, Button, useTheme } from '@mui/material'
import Grid from '@mui/material/Grid'
import { CurrencyChoice, Currency } from './CurrencyChoice'
import { makeStyles } from '@mui/styles'
import { toast } from 'react-toastify'
import { WalletContext } from '../../../WalletContext'
import { Theme } from '@mui/material/styles'
import DarkModeImage from '../../../images/darkMode'
import LightModeImage from '../../../images/lightMode'
import ComputerIcon from '@mui/icons-material/Computer'
import { UserContext } from '../../../UserContext'
import PageLoading from '../../../components/PageLoading.js'

const useStyles = makeStyles((theme: Theme) => ({
  root: {
    padding: theme.spacing(3),
    overflowWrap: 'anywhere',
    maxWidth: '800px',
    margin: '0 auto'
  },
  section: {
    marginBottom: theme.spacing(4)
  },
  themeButton: {
    width: '120px',
    height: '120px',
    borderRadius: theme.shape.borderRadius,
    border: `2px solid ${theme.palette.divider}`,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    transition: 'all 0.2s ease-in-out',
    '&.selected': {
      borderColor: theme.palette.mode === 'dark' ? '#FFFFFF' : theme.palette.primary.main,
      borderWidth: '2px',
      boxShadow: theme.palette.mode === 'dark' ? 'none' : theme.shadows[3]
    }
  }
}))

const Settings = () => {
  const classes = useStyles()
  const { settings, updateSettings } = useContext(WalletContext)
  const { pageLoaded } = useContext(UserContext)
  const [settingsLoading, setSettingsLoading] = useState(false)
  const theme = useTheme()
  const isDarkMode = theme.palette.mode === 'dark'

  const themes = ['light', 'dark', 'system']
  const [selectedTheme, setSelectedTheme] = useState(settings?.theme?.mode || 'system')
  const selectedCurrency = (settings?.currency || 'SATS').toUpperCase()

  useEffect(() => {
    if (settings?.theme?.mode) {
      setSelectedTheme(settings.theme.mode)
    }
  }, [settings])

  const handleThemeChange = async (themeOption: string) => {
    if (selectedTheme === themeOption) return

    try {
      setSettingsLoading(true)

      await updateSettings({
        ...settings,
        theme: {
          mode: themeOption
        }
      })

      setSelectedTheme(themeOption)

      toast.success('Theme updated!')
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Please try again.')
      setSelectedTheme(settings?.theme?.mode || 'system')
    } finally {
      setSettingsLoading(false)
    }
  }

  const handleCurrencyChange = async (currency: Currency) => {
    if (settingsLoading || selectedCurrency === currency) return

    try {
      setSettingsLoading(true)

      await updateSettings({
        ...settings,
        currency
      })

      toast.success('Currency saved.')
    } catch {
      toast.error('Couldn’t save this currency. Try again.')
    } finally {
      setSettingsLoading(false)
    }
  }

  const renderThemeIcon = (themeType: string) => {
    switch (themeType) {
      case 'light':
        return <LightModeImage />
      case 'dark':
        return <DarkModeImage />
      case 'system':
        return <ComputerIcon sx={{ fontSize: 40 }} />
      default:
        return null
    }
  }

  const getThemeButtonStyles = (themeType: string) => {
    switch (themeType) {
      case 'light':
        return {
          color: 'text.primary',
          backgroundColor: 'background.paper'
        }
      case 'dark':
        return {
          color: 'common.white',
          backgroundColor: 'grey.800'
        }
      case 'system':
        return {
          color: theme.palette.mode === 'dark' ? 'common.white' : 'text.primary',
          backgroundColor: theme.palette.mode === 'dark' ? 'grey.800' : 'background.paper',
          backgroundImage:
            theme.palette.mode === 'dark'
              ? 'linear-gradient(135deg, #474747 0%, #111111 100%)'
              : 'linear-gradient(135deg, #ffffff 0%, #f0f0f0 100%)'
        }
      default:
        return {}
    }
  }

  const getSelectedButtonStyle = (isSelected: boolean) => {
    if (!isSelected) return {}

    return isDarkMode
      ? {
          borderColor: 'common.white',
          borderWidth: '2px',
          outline: '1px solid rgba(255, 255, 255, 0.5)',
          boxShadow: 'none'
        }
      : {
          borderColor: 'primary.main',
          borderWidth: '2px',
          boxShadow: 3
        }
  }

  if (!pageLoaded) {
    return <PageLoading />
  }

  return (
    <div className={classes.root}>
      <Typography variant="h1" color="textPrimary" sx={{ mb: 2 }}>
        User Settings
      </Typography>
      <Typography variant="body1" color="textSecondary" sx={{ mb: 2 }}>
        Adjust your preferences to customize your experience.
      </Typography>

      {settingsLoading && (
        <Box sx={{ width: '100%', mb: 2 }}>
          <LinearProgress aria-label="Saving preferences" />
        </Box>
      )}

      <Paper elevation={0} className={classes.section} sx={{ p: 2, bgcolor: 'background.paper' }}>
        <CurrencyChoice
          selected={selectedCurrency}
          disabled={settingsLoading}
          onSelect={handleCurrencyChange}
        />
      </Paper>

      <Paper elevation={0} className={classes.section} sx={{ p: 3, bgcolor: 'background.paper' }}>
        <Typography component="h2" variant="h4" sx={{ mb: 2 }}>
          Choose Your Theme
        </Typography>
        <Typography variant="body1" color="textSecondary" sx={{ mb: 3 }}>
          Select a theme that's comfortable for your eyes.
        </Typography>

        <Grid container spacing={3} justifyContent="center">
          {themes.map(themeOption => (
            <Grid key={themeOption}>
              <Button
                aria-pressed={selectedTheme === themeOption}
                onClick={() => handleThemeChange(themeOption)}
                disabled={settingsLoading}
                className={`${classes.themeButton} ${selectedTheme === themeOption ? 'selected' : ''}`}
                sx={{
                  ...getThemeButtonStyles(themeOption),
                  ...(selectedTheme === themeOption && getSelectedButtonStyle(true))
                }}
              >
                {renderThemeIcon(themeOption)}
                <Typography
                  variant="body2"
                  sx={{ mt: 1, fontWeight: selectedTheme === themeOption ? 'bold' : 'normal' }}
                >
                  {themeOption.charAt(0).toUpperCase() + themeOption.slice(1)}
                </Typography>
              </Button>
            </Grid>
          ))}
        </Grid>
      </Paper>
    </div>
  )
}

export default Settings
