import { useContext, useState, useEffect, useRef } from 'react'
import {
  Button,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableRow,
  Paper,
  Box,
  Stack
} from '@mui/material'
import AmountDisplay from '../AmountDisplay/index.js'
import { ExchangeRateContext } from '../AmountDisplay/ExchangeRateContextProvider'
import CustomDialog from '../CustomDialog/index.js'
import { WalletContext } from '../../WalletContext'
import AppChip from '../AppChip/index.js'
import { Services } from '@bsv/wallet-toolbox-client'
import { UserContext } from '../../UserContext.js'
import { toast } from 'react-toastify'
import { determineUpgradeAmount } from '../../utils/determineUpgradeAmount.js'

const services = new Services('main')
const bsvFormat = new Intl.NumberFormat(undefined, {
  useGrouping: false,
  minimumFractionDigits: 8,
  maximumFractionDigits: 8
})
const validRate = (value: number) => Number.isFinite(value) && value > 0
const validSpendingAmount = (amount: number) =>
  Number.isSafeInteger(amount) && amount > 0 && amount <= 2_100_000_000_000_000

// Fall back to exact units when a fiat quote isn't available. An ellipsis
// is not enough information for a spending decision.
function SpendingAmount({ amount }: Readonly<{ amount: number }>) {
  const { settings, network } = useContext(WalletContext)
  const rates = useContext(ExchangeRateContext)
  const unit = settings?.currency?.toUpperCase()
  const quoted =
    validRate(rates.satoshisPerUSD) &&
    (unit === 'USD' ||
      (unit === 'EUR' && validRate(rates.eurPerUSD)) ||
      (unit === 'GBP' && validRate(rates.gbpPerUSD)))
  if (network === 'testnet') return <>{amount.toLocaleString()} test sats</>
  if (unit === 'BSV') return <>{bsvFormat.format(amount / 100_000_000)} BSV</>
  if (quoted) return <AmountDisplay>{amount}</AmountDisplay>
  return <>{amount.toLocaleString()} sats</>
}

const SpendingAuthorizationHandler: React.FC = () => {
  const { managers, spendingRequests, advanceSpendingQueue } = useContext(WalletContext)

  const { spendingAuthorizationModalOpen } = useContext(UserContext)

  const [quote, setQuote] = useState<{ requestID: string; usdPerBsv: number }>()
  const [pending, setPending] = useState(false)
  const deciding = useRef(false)
  const currentRequest = spendingRequests[0]?.requestID

  async function decide(granted: boolean, singular = true, amount?: number) {
    const manager = managers.permissionsManager
    if (!manager || !currentRequest || deciding.current) return

    deciding.current = true
    setPending(true)
    try {
      if (granted)
        await manager.grantPermission({ requestID: currentRequest, ephemeral: singular, amount })
      else await manager.denyPermission(currentRequest)
    } catch (error) {
      const action = granted ? 'save the spending authorization' : 'deny the spending request'
      const detail = error instanceof Error ? error.message : String(error)
      toast.error(`Could not ${action}: ${detail}`)
    } finally {
      deciding.current = false
      setPending(false)
      advanceSpendingQueue()
    }
  }

  useEffect(() => {
    if (!currentRequest) return
    let cancelled = false
    void services.getBsvExchangeRate().then(
      rate => {
        if (!cancelled && Number.isFinite(rate) && rate > 0)
          setQuote({ requestID: currentRequest, usdPerBsv: rate })
      },
      error => {
        if (!cancelled) console.error('Could not refresh the spending-limit exchange rate:', error)
      }
    )
    return () => {
      cancelled = true
    }
  }, [currentRequest])

  if (spendingRequests.length === 0) {
    return null
  }

  // Get the current permission request
  const currentPerm = spendingRequests[0]
  if (!validSpendingAmount(currentPerm.authorizationAmount)) {
    return (
      <CustomDialog open={spendingAuthorizationModalOpen} title="Check the amount">
        <Stack spacing={2} sx={{ overflowWrap: 'anywhere' }}>
          <AppChip size={2.5} label={currentPerm.originator} clickable={false} showDomain />
          <Box role="alert">
            The app supplied an invalid amount. Deny this request and check with the app.
          </Box>
          <Button variant="outlined" disabled={pending} onClick={() => void decide(false)}>
            Deny
          </Button>
        </Stack>
      </CustomDialog>
    )
  }

  // The editor sends no transaction lines. A payment can supply the same
  // reason, but its line items must still be reviewed as a payment.
  const editor = currentPerm.lineItems.length === 0
  const isSpendingLimitIncrease = editor && currentPerm.description === 'Increase spending limit'
  const isCreateSpendingLimit = editor && currentPerm.description === 'Create a spending limit'
  const isLimitChange = isSpendingLimitIncrease || isCreateSpendingLimit
  const previousAmount = currentPerm.amountPreviouslyAuthorized ?? 0
  const suggestedAmount =
    quote?.requestID === currentRequest && quote !== undefined
      ? determineUpgradeAmount(previousAmount, quote.usdPerBsv)
      : undefined
  const upgradeAmount =
    suggestedAmount !== undefined &&
    validSpendingAmount(suggestedAmount) &&
    suggestedAmount > previousAmount &&
    suggestedAmount >= currentPerm.authorizationAmount
      ? suggestedAmount
      : undefined

  // Determine dialog title
  const getDialogTitle = () => {
    if (isSpendingLimitIncrease) {
      return 'Spending Limit Increase'
    }
    if (isCreateSpendingLimit) {
      return 'Set Spending Limit'
    }
    return !currentPerm.renewal ? 'Spending Request' : 'Spending Check-in'
  }

  return (
    <CustomDialog open={spendingAuthorizationModalOpen} title={getDialogTitle()}>
      <Box sx={{ overflowWrap: 'anywhere' }}>
        <Stack alignItems="center">
          <AppChip size={2.5} label={currentPerm.originator} clickable={false} showDomain />

          {isSpendingLimitIncrease && (
            // Spending limit increases
            <Box sx={{ textAlign: 'center', my: 3, width: '100%' }}>
              <Box sx={{ mb: 2 }}>This app would like to increase its spending limit to:</Box>
              <Box
                sx={{
                  fontSize: '1.5rem',
                  fontWeight: 'bold',
                  color: 'secondary.main',
                  mb: 2
                }}
              >
                <SpendingAmount amount={currentPerm.authorizationAmount} />
                /month
              </Box>
              <Box
                sx={{
                  fontSize: '0.875rem',
                  color: 'text.secondary',
                  fontStyle: 'italic'
                }}
              >
                Reason: Increase spending limit
              </Box>
            </Box>
          )}
          {isCreateSpendingLimit && (
            // New spending limits
            <Box sx={{ textAlign: 'center', my: 3, width: '100%' }}>
              <Box sx={{ mb: 2 }}>Set a monthly spending limit for this app:</Box>
              <Box
                sx={{
                  fontSize: '1.5rem',
                  fontWeight: 'bold',
                  color: 'primary.main',
                  mb: 2
                }}
              >
                <SpendingAmount amount={currentPerm.authorizationAmount} />
                /month
              </Box>
              <Box
                sx={{
                  fontSize: '0.875rem',
                  color: 'text.secondary',
                  fontStyle: 'italic'
                }}
              >
                This will allow the app to spend up to this amount each month without asking for
                permission.
              </Box>
            </Box>
          )}
          {!isLimitChange && (
            <TableContainer
              component={Paper}
              sx={{
                my: 2,
                containerType: 'inline-size',
                width: '100%'
              }}
            >
              <Table
                sx={{
                  width: '100%',
                  tableLayout: 'fixed',
                  '@container (max-width: 18rem)': {
                    '& tr': { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)' },
                    '& tr th': { borderBottom: 0, pb: 0 },
                    '& tr td': { borderTop: 0, pt: 0 }
                  },
                  '& th, & td': {
                    px: 1.25,
                    py: 1.5
                  }
                }}
                aria-label="Payment details"
                size="medium"
              >
                <TableBody>
                  {currentPerm.lineItems.map((item, idx) => (
                    <TableRow
                      key={`item-${idx}-${item.description || 'unnamed'}`}
                      sx={{
                        '&:nth-of-type(odd)': {
                          bgcolor: 'background.default'
                        },
                        transition: 'background-color 0.2s ease',
                        '&:hover': {
                          bgcolor: 'action.hover'
                        }
                      }}
                    >
                      <TableCell
                        component="th"
                        scope="row"
                        sx={{
                          fontWeight: 500,
                          color: 'text.primary'
                        }}
                      >
                        {item.type === 'input' && <strong>Credit · </strong>}
                        {item.description || '—'}
                      </TableCell>
                      <TableCell
                        align="right"
                        sx={{
                          fontWeight: 600,
                          color: 'text.primary'
                        }}
                      >
                        <SpendingAmount
                          amount={item.type === 'input' ? -item.satoshis : item.satoshis}
                        />
                      </TableCell>
                    </TableRow>
                  ))}
                  <TableRow
                    sx={{
                      '& td, & th': {
                        fontWeight: 700,
                        borderTop: '1px solid',
                        borderColor: 'divider'
                      }
                    }}
                  >
                    <TableCell component="th" scope="row">
                      Total
                    </TableCell>
                    <TableCell align="right">
                      <SpendingAmount amount={currentPerm.authorizationAmount} />
                    </TableCell>
                  </TableRow>
                </TableBody>
              </Table>
            </TableContainer>
          )}
        </Stack>

        <Stack spacing={1} sx={{ '& button': { minHeight: 44, overflowWrap: 'anywhere' } }}>
          {isLimitChange ? (
            <Button
              variant="contained"
              disabled={pending}
              onClick={() => {
                void decide(true, false, currentPerm.authorizationAmount)
              }}
            >
              {isSpendingLimitIncrease ? 'Approve Increase' : 'Set Limit'}
            </Button>
          ) : (
            <>
              <Button
                variant="contained"
                disabled={pending}
                onClick={() => {
                  void decide(true)
                }}
              >
                Spend once
              </Button>
              <Button
                variant="outlined"
                disabled={pending || upgradeAmount === undefined}
                onClick={() => {
                  if (upgradeAmount !== undefined) void decide(true, false, upgradeAmount)
                }}
              >
                {upgradeAmount === undefined ? (
                  'Monthly limit unavailable'
                ) : (
                  <span>
                    Allow up to <SpendingAmount amount={upgradeAmount} /> per month
                  </span>
                )}
              </Button>
            </>
          )}
          <Button
            variant="outlined"
            disabled={pending}
            onClick={() => {
              void decide(false)
            }}
          >
            {isLimitChange ? 'Cancel' : 'Deny'}
          </Button>
        </Stack>
      </Box>
    </CustomDialog>
  )
}

export default SpendingAuthorizationHandler
