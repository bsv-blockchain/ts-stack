import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogContentText,
  DialogActions,
  Button,
  Typography,
  LinearProgress,
  Box,
  TextField
} from '@mui/material'
import {
  FC,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useId,
  useRef,
  useState
} from 'react'
import { toast } from 'react-toastify'
import {
  paymentUnits,
  transferAmount,
  validQuote
} from '../pages/Dashboard/Transfer/transferAmount'
import { WalletContext } from '../WalletContext'
import { PermissionToken } from '@bsv/wallet-toolbox-client'
// NOTE: rely on the same exchange-rate provider used by AmountDisplay
import { ExchangeRateContext } from './AmountDisplay/ExchangeRateContextProvider'
import AppLogo from './AppLogo'

type Props = {
  app: string
  /** Set to zero to hide the spending editor, which displays one authorization. */
  limit?: number
  onEmptyList?: () => void
}

export const SpendingAuthorizationList: FC<Props> = ({ app, limit, onEmptyList }) => {
  const { activeProfile, network } = useContext(WalletContext)
  const scope = JSON.stringify([app, network, activeProfile?.identityKey, activeProfile?.id])
  return limit === 0 ? null : (
    <SpendingAuthorizationEditor key={scope} app={app} onEmptyList={onEmptyList} />
  )
}

function SpendingProgress({ message }: Readonly<{ message: string }>) {
  return (
    <Box role="status" textAlign="center" pt={6}>
      <Box p={3} display="flex" justifyContent="center" alignItems="center">
        <AppLogo rotate size={50} />
      </Box>
      <Typography variant="body1" sx={{ mt: 2 }}>
        {message}
      </Typography>
    </Box>
  )
}

type Limit = { token?: PermissionToken; spent: number }

function sameLimit(left?: PermissionToken, right?: PermissionToken) {
  return (
    left?.txid === right?.txid &&
    left?.outputIndex === right?.outputIndex &&
    left?.authorizedAmount === right?.authorizedAmount &&
    left?.originator === right?.originator
  )
}

function SpendingSummary({
  limit,
  unit,
  onRevoke,
  children
}: Readonly<{ limit: Limit; unit: string; onRevoke: () => void; children: ReactNode }>) {
  const total = limit.token?.authorizedAmount ?? 0
  const spent = Math.max(0, limit.spent)
  return (
    <Box sx={{ overflowWrap: 'anywhere' }}>
      <Typography component="h2" variant="h6" gutterBottom>
        Monthly spending limit
      </Typography>
      <Typography gutterBottom>
        {spent.toLocaleString()} of {total.toLocaleString()} {unit} spent
      </Typography>
      <LinearProgress
        aria-label="Monthly spending"
        variant="determinate"
        value={total > 0 ? Math.min((spent / total) * 100, 100) : 0}
        sx={{ height: 8, borderRadius: 4, mb: 3 }}
      />
      {children}
      <Box mt={3} textAlign="center">
        <Button variant="outlined" color="error" onClick={onRevoke} sx={{ minHeight: 44 }}>
          Revoke
        </Button>
      </Box>
    </Box>
  )
}

const decimal =
  new Intl.NumberFormat().formatToParts(1.1).find(part => part.type === 'decimal')?.value ?? '.'

type Review = 'lower' | 'revoke'

function canSubmit(review: Review | undefined, limit: Limit, valid: boolean, lower: boolean) {
  if (review === 'revoke') return !!limit.token
  return valid && lower === (review === 'lower')
}

function LimitField({
  units,
  unit,
  current,
  hasLimit,
  input,
  result,
  valid,
  lower,
  onEdit,
  pasteError,
  onReview
}: Readonly<{
  units: ReturnType<typeof paymentUnits>
  unit: string
  current: number
  hasLimit: boolean
  input: string
  result: ReturnType<typeof transferAmount>
  valid: boolean
  lower: boolean
  onEdit: (input: string, invalidPaste: boolean) => void
  pasteError: boolean
  onReview: () => void
}>) {
  const fieldId = useId()
  const { amount } = result
  let help = input ? result.error : undefined
  if (amount !== undefined)
    help =
      amount === current
        ? 'This is already the monthly limit.'
        : `Monthly limit of ${amount.toLocaleString()} ${unit}.`
  if (pasteError) help = 'Enter one amount on a single line.'
  return units.supported ? (
    <Box
      sx={{
        display: 'grid',
        gridTemplateColumns: 'minmax(0, 1fr)',
        gap: 1,
        overflowWrap: 'anywhere'
      }}
    >
      <Typography component="label" htmlFor={fieldId}>
        {hasLimit ? 'Enter new limit' : 'Enter limit'} in {units.label}
      </Typography>
      <TextField
        id={fieldId}
        value={input}
        size="small"
        inputProps={{ inputMode: units.precision ? 'decimal' : 'numeric' }}
        onChange={e => onEdit(e.target.value, false)}
        onPaste={e => {
          if (/[\r\n]/.test(e.clipboardData.getData('text'))) {
            e.preventDefault()
            onEdit('', true)
          }
        }}
        error={pasteError || (!!input && !!result.error)}
        helperText={help}
        FormHelperTextProps={{ 'aria-live': 'polite', sx: { mx: 0 } }}
      />
      {input !== '' && (
        <Button variant="contained" disabled={!valid} sx={{ minHeight: 44 }} onClick={onReview}>
          {lower ? 'Review lower limit' : 'Review limit'}
        </Button>
      )}
    </Box>
  ) : (
    <Typography role="status">
      Choose a currency in Settings before setting a limit. For British pounds, select GBP.
    </Typography>
  )
}

function SpendingAuthorizationEditor({ app, onEmptyList }: Readonly<Omit<Props, 'limit'>>) {
  const { managers, spendingRequests, settings, activeProfile, network, adminOriginator } =
    useContext(WalletContext)
  const manager = managers.permissionsManager
  const identity = activeProfile?.identityKey
  const rates = useContext(ExchangeRateContext)
  const units = paymentUnits(settings?.currency, network, rates)
  const unit = network === 'testnet' ? 'test sats' : 'sats'
  const [limit, setLimit] = useState<Limit>()
  const [failed, setFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [input, setInput] = useState('')
  const [pasteError, setPasteError] = useState(false)
  const [review, setReview] = useState<Review>()
  const [expired, setExpired] = useState('')
  const token = limit?.token
  const current = token?.authorizedAmount ?? 0
  const result = transferAmount(input, units, decimal)
  const amount = result.amount
  const valid =
    amount !== undefined && amount !== current && expired !== units.key && validQuote(units)
  const lower = valid && amount < current
  const loading = useRef(0)
  const active = useRef(false)
  useLayoutEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])
  const submitting = useRef(false)
  const empty = useRef(onEmptyList)
  useLayoutEffect(() => {
    empty.current = onEmptyList
  }, [onEmptyList])

  const list = useCallback(async () => {
    if (!manager || !identity) throw new Error('Wallet unavailable')
    const tokens = await manager.listSpendingAuthorizations({ originator: app })
    if (
      tokens.length > 1 ||
      (tokens.length && (!tokens[0]?.txid || tokens[0].authorizedAmount == null))
    )
      throw new Error('Check the active spending limit')
    return tokens[0]
  }, [app, manager, identity])

  const refresh = useCallback(async () => {
    const id = ++loading.current
    setFailed(false)
    try {
      const token = await list()
      const spent = token && manager ? await manager.querySpentSince(token) : 0
      if (id !== loading.current) return
      setLimit({ token, spent })
      if (!token) empty.current?.()
    } catch {
      if (id === loading.current) setFailed(true)
    }
  }, [list, manager])

  useEffect(() => {
    void refresh()
    return () => {
      loading.current++
    }
  }, [refresh])
  const previous = useRef(spendingRequests.length)
  useEffect(() => {
    const finished = previous.current > 0 && !spendingRequests.length
    previous.current = spendingRequests.length
    if (finished && !submitting.current) void refresh()
  }, [spendingRequests.length, refresh])

  // An edit never carries over to another wallet, token, unit or quote.
  useLayoutEffect(() => {
    setInput('')
    setPasteError(false)
    setReview(undefined)
  }, [manager, units.key, limit])
  useEffect(() => {
    if (!input || !units.rate || !amount) return
    const timer = setTimeout(
      () => {
        setExpired(units.key)
        setReview(undefined)
      },
      Math.max(0, units.rate.expires - Date.now())
    )
    return () => clearTimeout(timer)
  }, [input, units.key, units.rate?.expires, amount])

  // Invalidate pending reads as soon as the editor changes, including unmount.
  const revision = useRef(0)
  useLayoutEffect(
    () => () => {
      revision.current++
    },
    [manager, limit, input, units.key, review]
  )
  const finishSave = async (read: number) => {
    if (!active.current) return
    setReview(undefined)
    setInput('')
    if (loading.current === read) await refresh()
    submitting.current = false
    if (active.current) setSaving(false)
  }
  const save = async () => {
    const removing = review === 'revoke'
    if (!manager || !identity || !limit || submitting.current) return
    if (!canSubmit(review, limit, valid, lower)) return
    submitting.current = true
    setSaving(true)
    const id = revision.current
    const read = loading.current
    const isCurrent = () =>
      id === revision.current && active.current && (removing || validQuote(units))
    const verify = async (expected?: PermissionToken) => {
      const fresh = await list()
      const key = await manager.getPublicKey({ identityKey: true }, adminOriginator)
      const chain = await manager.getNetwork({}, adminOriginator)
      if (
        !isCurrent() ||
        key.publicKey !== identity ||
        chain.network !== network ||
        !sameLimit(fresh, expected)
      )
        throw new Error('Check the current limit before trying again')
    }
    try {
      await verify(token)
      if (!isCurrent()) return
      if (token && review) {
        // Lowering uses two separate wallet operations. Never replace a
        // different token or a limit that has not yet been removed.
        await manager.revokePermission(token)
        if (removing || !isCurrent()) return
        await verify()
      }
      if (!isCurrent() || amount === undefined) return
      await manager.ensureSpendingAuthorization({
        originator: app,
        satoshis: amount,
        seekPermission: true,
        reason: token && !lower ? 'Increase spending limit' : 'Create a spending limit'
      })
    } catch {
      if (id === revision.current)
        toast.error('Check the current spending limit before trying again.')
    } finally {
      await finishSave(read)
    }
  }

  if (failed)
    return (
      <Box role="alert">
        Couldn’t check the spending limit. <Button onClick={() => void refresh()}>Try again</Button>
      </Box>
    )
  if (!limit || saving)
    return (
      <SpendingProgress message={saving ? 'Updating spending limit…' : 'Loading spending limit…'} />
    )
  const editor = (
    <LimitField
      units={units}
      unit={unit}
      current={current}
      hasLimit={!!token}
      input={input}
      result={result}
      valid={valid}
      lower={lower}
      onEdit={(value, invalidPaste) => {
        setReview(undefined)
        setPasteError(invalidPaste)
        setInput(value)
      }}
      pasteError={pasteError}
      onReview={() => (lower ? setReview('lower') : void save())}
    />
  )
  return (
    <>
      <Dialog
        open={!!review}
        maxWidth="xs"
        sx={{ '& .MuiDialog-paper': { m: 2, overflowWrap: 'anywhere' } }}
        onClose={() => setReview(undefined)}
      >
        <DialogTitle>
          {review === 'lower' ? 'Lower spending limit?' : 'Revoke authorization?'}
        </DialogTitle>
        <DialogContent tabIndex={0}>
          <DialogContentText sx={{ overflowWrap: 'anywhere' }}>
            {review === 'lower'
              ? `Remove ${app}’s ${current.toLocaleString()} ${unit} limit permanently, then approve ${amount?.toLocaleString()} ${unit} a month.`
              : `Remove the spending limit for ${app}? The app will need to ask before spending again.`}
          </DialogContentText>
        </DialogContent>
        <DialogActions
          sx={{
            flexWrap: 'wrap',
            gap: 1,
            '& button': { minHeight: 44, maxWidth: '100%', whiteSpace: 'normal' }
          }}
        >
          <Button autoFocus onClick={() => setReview(undefined)}>
            Cancel
          </Button>
          <Button color="error" onClick={() => void save()} disabled={review === 'lower' && !lower}>
            {review === 'lower' ? 'Remove and continue' : 'Revoke'}
          </Button>
        </DialogActions>
      </Dialog>
      {token ? (
        <SpendingSummary limit={limit} unit={unit} onRevoke={() => setReview('revoke')}>
          {editor}
        </SpendingSummary>
      ) : (
        <Box pt={2}>
          <Typography paragraph>This app must ask for permission before spending.</Typography>
          {editor}
        </Box>
      )}
    </>
  )
}

export default SpendingAuthorizationList
