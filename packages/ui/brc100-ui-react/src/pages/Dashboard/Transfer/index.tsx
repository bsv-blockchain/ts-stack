// src/routes/PeerPayRoute.tsx
import React, { useCallback, useEffect, useMemo, useState, useContext, useRef } from 'react'
import {
  Alert,
  Box,
  Button,
  Container,
  LinearProgress,
  List,
  ListItem,
  Paper,
  Snackbar,
  Stack,
  TextField,
  Typography,
  Select,
  MenuItem,
  FormControl,
  CircularProgress,
  OutlinedInput
} from '@mui/material'
import { Transaction } from '@bsv/sdk'
import { PeerPayClient, IncomingPayment } from '@bsv/message-box-client'
import { WalletContext } from '../../../WalletContext'
import { toast } from 'react-toastify'
import { MESSAGEBOX_HOST } from '../../../config'
import { ExchangeRateContext } from '../../../components/AmountDisplay/ExchangeRateContextProvider'
import { paymentUnits, transferAmount, validQuote } from './transferAmount'
import { WalletProfile } from '../../../types/WalletProfile'
import { beforeSigning, reviewMarker, reviewScope, withTransferLock } from './sendReview'

export type PeerPayRouteProps = {
  defaultRecipient?: string
}

/* --------------------------- Inline: Payment Form -------------------------- */
type PaymentFormProps = {
  peerPay: PeerPayClient
  onSent?: () => void
  defaultRecipient?: string
}
function PaymentForm({ peerPay, onSent, defaultRecipient }: Readonly<PaymentFormProps>) {
  const { managers, activeProfile, network, adminOriginator, settings } = useContext(WalletContext)
  const [recipient, setRecipient] = useState(defaultRecipient ?? '')
  const [sending, setSending] = useState(false)
  const sendingRef = useRef(false)
  const [profiles, setProfiles] = useState<WalletProfile[]>([])
  const units = paymentUnits(settings?.currency, network, useContext(ExchangeRateContext))
  const decimal = useMemo(
    () => new Intl.NumberFormat().formatToParts(1.1).find(p => p.type === 'decimal')?.value ?? '.',
    []
  )
  const [entry, setEntry] = useState<{ raw: string; key: string }>()
  const [pasteError, setPasteError] = useState(false)
  const amountId = React.useId()
  const [expired, setExpired] = useState('')
  const quoteKey = useRef(units.key)
  React.useLayoutEffect(() => {
    quoteKey.current = units.key
  }, [units.key])
  const input = entry?.raw ?? ''
  const changed = !!entry && entry.key !== units.key
  const result = changed
    ? { error: 'The unit or rate changed. Re-enter the amount to review it.' }
    : transferAmount(input, units, decimal)
  const amount = result.amount ?? 0
  useEffect(() => {
    if (!entry || !units.rate || !amount) return
    const timeout = setTimeout(
      () => setExpired(entry.key),
      Math.max(0, units.rate.expires - Date.now())
    )
    return () => clearTimeout(timeout)
  }, [entry, amount, units.rate?.expires])
  const otherProfiles = useMemo(
    () => profiles.filter(p => p.identityKey !== activeProfile?.identityKey),
    [profiles, activeProfile?.identityKey]
  )

  const handleAmountChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const raw = event.target.value
    setPasteError(false)
    setEntry(raw ? { raw, key: units.key } : undefined)
    setMessage('')
  }

  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        if (!managers?.walletManager) return
        const list: WalletProfile[] = await managers.walletManager.listProfiles()
        if (!alive) return
        const cloned = list.map(p => ({
          id: [...p.id],
          name: String(p.name),
          createdAt: p.createdAt ?? null,
          active: !!p.active,
          identityKey: p.identityKey
        }))
        setProfiles(cloned)
      } catch (e) {
        toast.error('[PaymentForm] listProfiles error:', e as any)
      }
    })()
    return () => {
      alive = false
    }
  }, [managers])

  const [message, setMessage] = useState('')
  const [review, setReview] = useState<string>()
  const [loading, setLoading] = useState(false)
  const [storageError, setStorageError] = useState(false)
  const sender = activeProfile?.identityKey
  const target = recipient.trim()
  const scope = sender && target ? reviewScope(network, sender, target) : undefined
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  useEffect(() => {
    let current = true
    setReview(undefined)
    setMessage('')
    setStorageError(false)
    setLoading(!!scope)
    if (scope)
      void reviewMarker(scope)
        .then(value => {
          if (current) setReview(value)
        })
        .catch(() => {
          if (current) setStorageError(true)
        })
        .finally(() => {
          if (current) setLoading(false)
        })
    return () => {
      current = false
    }
  }, [scope])

  function clearAmount() {
    setEntry(undefined)
    setPasteError(false)
  }

  let helperText = input ? result.error : undefined
  if (units.rate && amount)
    helperText = 'You’ll send ' + amount.toLocaleString() + ' sats before wallet fees.'
  if (pasteError) helperText = 'Enter one amount on a single line.'

  const canSend =
    !!scope &&
    amount > 0 &&
    expired !== units.key &&
    validQuote(units) &&
    !sending &&
    !loading &&
    !review &&
    !storageError

  const submit = async (key: string) => {
    const id = crypto.randomUUID()
    const marker = await reviewMarker(key, { expected: undefined, next: id })
    if (marker !== id) {
      clearAmount()
      setReview(marker)
      return
    }
    let stage: 'inbox' | 'wallet' | 'send' = 'inbox'
    try {
      // Both profiles read this inbox. A different advertised relay can accept
      // a payment notice the destination profile will never see.
      const host = await peerPay.preflightPayment(target, MESSAGEBOX_HOST)
      if (host !== MESSAGEBOX_HOST) throw new Error('Unexpected profile inbox')
      stage = 'wallet'
      const wallet = managers.permissionsManager
      const identity = await wallet?.getPublicKey({ identityKey: true }, adminOriginator)
      const chain = await wallet?.getNetwork({}, adminOriginator)
      if (
        !alive.current ||
        identity?.publicKey !== sender ||
        chain?.network !== network ||
        quoteKey.current !== units.key ||
        !validQuote(units)
      )
        throw new Error('Wallet changed')
      // One HTTP send. A lost live acknowledgement could otherwise cause a
      // second notice after the first was already collected by the recipient.
      stage = 'send'
      await peerPay.sendPayment({ recipient: target, amount }, host)
    } catch (error) {
      if (stage === 'send' && !beforeSigning(error)) {
        clearAmount()
        setReview(id)
        return
      }
      setMessage(
        stage === 'inbox'
          ? 'No payment was sent. We couldn’t confirm free delivery to this inbox. Check the profile or try again later.'
          : 'Transfer stopped before signing. No payment was sent.'
      )
      setReview(await reviewMarker(key, { expected: id }))
      return
    }
    clearAmount()
    setMessage('Sent to the profile’s inbox. Open that profile to receive the transfer.')
    setReview(await reviewMarker(key, { expected: id }))
    onSent?.()
  }

  const updateTransfer = async (expected?: string) => {
    if (!scope || sendingRef.current || (!expected && !canSend)) return
    sendingRef.current = true
    setSending(true)
    setMessage('')
    try {
      const ran = await withTransferLock(scope, async () => {
        if (expected) setReview(await reviewMarker(scope, { expected }))
        else await submit(scope)
      })
      if (!ran) {
        clearAmount()
        setMessage('A transfer is open in another tab. Check that tab before continuing.')
        setReview(await reviewMarker(scope))
      }
    } catch {
      setStorageError(true)
    } finally {
      sendingRef.current = false
      setSending(false)
    }
  }

  return (
    <Paper elevation={2} sx={{ p: 2 }}>
      <Typography variant="h6" component="h2" sx={{ mb: 1 }}>
        Send to a profile
      </Typography>
      <Stack spacing={2}>
        <Stack spacing={2}>
          <FormControl fullWidth>
            <Select
              inputProps={{ 'aria-label': 'Destination profile' }}
              disabled={sending}
              value={recipient}
              displayEmpty
              onChange={e => {
                clearAmount()
                setRecipient(e.target.value as string)
              }}
              renderValue={val => {
                if (!val) return 'Profile'
                const p = profiles.find(p => p.identityKey === val)
                return p ? `${p.name} — ${p.identityKey.slice(0, 10)}` : val
              }}
              input={
                <OutlinedInput
                  notched={false}
                  sx={{
                    '&& .MuiSelect-select': {
                      height: 'auto',
                      whiteSpace: 'normal',
                      overflowWrap: 'anywhere'
                    }
                  }}
                />
              }
            >
              {otherProfiles.map(p => (
                <MenuItem
                  key={p.identityKey}
                  value={p.identityKey}
                  sx={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}
                >
                  {p.name} — {p.identityKey.slice(0, 10)}
                </MenuItem>
              ))}
            </Select>
          </FormControl>
        </Stack>
        {units.supported ? (
          <Stack spacing={0.5}>
            <Typography component="label" htmlFor={amountId}>
              Enter Amount ({units.label})
            </Typography>
            <TextField
              id={amountId}
              disabled={sending || !!review || storageError}
              variant="outlined"
              value={input}
              inputProps={{ inputMode: units.precision ? 'decimal' : 'numeric' }}
              onChange={handleAmountChange}
              onPaste={event => {
                // A single-line field removes newlines before onChange can see them.
                if (/[\r\n]/.test(event.clipboardData.getData('text'))) {
                  event.preventDefault()
                  setEntry(undefined)
                  setPasteError(true)
                }
              }}
              error={pasteError || (!!input && !!result.error)}
              helperText={helperText}
              FormHelperTextProps={{
                'aria-live': 'polite',
                sx: { mx: 0, overflowWrap: 'anywhere' }
              }}
              fullWidth
            />
          </Stack>
        ) : (
          <Typography role="status" sx={{ overflowWrap: 'anywhere' }}>
            Choose a currency in Settings before sending. For British pounds, select GBP.
          </Typography>
        )}
        {message && (
          <Alert severity="info" role="status">
            {message}
          </Alert>
        )}
        {review && (
          <Alert
            severity="warning"
            sx={{ '& .MuiAlert-message': { minWidth: 0, overflowWrap: 'anywhere' } }}
          >
            Transfer status unknown. Don’t send again. Check both profiles for the original payment.
            <Button
              color="inherit"
              variant="outlined"
              sx={{ mt: 1, minHeight: 44, maxWidth: '100%', textTransform: 'none' }}
              disabled={sending}
              onClick={() => updateTransfer(review)}
            >
              I verified receipt or cancellation
            </Button>
          </Alert>
        )}
        {storageError && (
          <Alert severity="warning">
            Can’t check previous transfers. Check both profiles before trying again.
          </Alert>
        )}
        <Box>
          <Button
            variant="contained"
            disabled={!canSend}
            onClick={() => updateTransfer()}
            sx={{ minHeight: 44 }}
          >
            {sending && !review ? 'Sending…' : 'Send'}
          </Button>
        </Box>
      </Stack>
    </Paper>
  )
}

/* --------------------------- Inline: Payment List -------------------------- */
type PaymentRow = { payment: IncomingPayment; output: string | undefined }

type PaymentListProps = {
  payments: ReadonlyMap<string, PaymentRow>
  loading: boolean
  unavailable: boolean
  onRefresh: () => Promise<void>
  peerPay: PeerPayClient
}

function paymentOutput({ token }: IncomingPayment): string | undefined {
  try {
    // A refreshed proof or relay ID can still refer to the same wallet credit.
    const tx = Transaction.fromAtomicBEEF(token.transaction)
    const index = token.outputIndex ?? 0
    if (tx.outputs[index]?.satoshis !== token.amount) return undefined
    return tx.id('hex') + '.' + index
  } catch {
    return undefined
  }
}

// Keep the received object intact. The client binds it to the original relay.
// IDs alone can repeat. A new proof for the same output is still one credit.
function addPayment(rows: Map<string, PaymentRow>, payment: IncomingPayment) {
  const output = paymentOutput(payment)
  const key = output ?? JSON.stringify([payment.messageId, payment.sender])
  rows.set(key, { payment, output })
}

function shortKey(key: string) {
  return key.slice(0, 8) + '…' + key.slice(-6)
}

function PaymentList({
  payments,
  loading,
  unavailable,
  onRefresh,
  peerPay
}: Readonly<PaymentListProps>) {
  const unit = useContext(WalletContext).network === 'testnet' ? ' test sats' : ' sats'
  const busy = useRef(false)
  const [receiving, setReceiving] = useState<IncomingPayment>()
  const [confirmed, setConfirmed] = useState<Set<string>>(() => new Set())
  const [result, setResult] = useState<{ received: boolean; amount: number }>()
  const pending = [...payments.entries()].filter(
    ([, row]) => !row.output || !confirmed.has(row.output)
  )

  const accept = async (payment: IncomingPayment, output: string) => {
    if (busy.current || confirmed.has(output)) return
    busy.current = true
    setReceiving(payment)
    setResult(undefined)
    const amount = payment.token.amount
    try {
      // Only this original object carries the client's source binding.
      const receipt = await peerPay.acceptPayment(payment)
      if (receipt?.paymentResult?.accepted !== true) throw new Error('Unconfirmed receipt')
      setConfirmed(previous => new Set(previous).add(output))
      setResult({ received: true, amount })
    } catch {
      setResult({ received: false, amount })
    } finally {
      await onRefresh()
      busy.current = false
      setReceiving(undefined)
    }
  }

  return (
    <Paper elevation={2} sx={{ p: 2 }}>
      <Stack
        direction="row"
        justifyContent="space-between"
        alignItems="center"
        flexWrap="wrap"
        mb={1}
      >
        <Typography variant="h6" component="h2">
          Incoming transfers
        </Typography>
        <Button onClick={onRefresh} disabled={loading || !!receiving} sx={{ minHeight: 44 }}>
          Refresh
        </Button>
      </Stack>
      {result && (
        <Alert
          severity={result.received ? 'success' : 'warning'}
          role={result.received ? 'status' : 'alert'}
          sx={{ mb: 1, overflowWrap: 'anywhere' }}
        >
          {result.received
            ? 'Received ' + result.amount.toLocaleString() + unit + '.'
            : 'Couldn’t confirm ' +
              result.amount.toLocaleString() +
              unit +
              '. Check your wallet. Don’t ask for another payment.'}
        </Alert>
      )}
      {loading && <LinearProgress aria-label="Updating incoming transfers" />}
      {unavailable && !loading && (
        <Typography role="alert">
          Couldn’t load incoming transfers. Select Refresh to try again.
        </Typography>
      )}
      {!loading && !unavailable && pending.length === 0 && result?.received !== false && (
        <Typography color="text.secondary">Nothing to receive.</Typography>
      )}
      {pending.length > 0 && (
        <List disablePadding>
          {pending.map(([key, { payment, output }]) => {
            const amount = payment.token.amount.toLocaleString() + unit
            const sender = shortKey(payment.sender)
            const active = receiving === payment
            return (
              <ListItem key={key} disableGutters divider sx={{ gap: 1, flexWrap: 'wrap' }}>
                <Box sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                  <Typography fontWeight={600}>{amount}</Typography>
                  <Typography variant="body2" color="text.secondary">
                    From {sender}
                  </Typography>
                </Box>
                {output ? (
                  <Button
                    variant="contained"
                    sx={{ ml: 'auto', minHeight: 44 }}
                    aria-label={(active ? 'Receiving ' : 'Receive ') + amount + ' from ' + sender}
                    startIcon={active ? <CircularProgress size={16} color="inherit" /> : undefined}
                    disabled={loading || !!receiving || unavailable}
                    onClick={() => accept(payment, output)}
                  >
                    {active ? 'Receiving…' : 'Receive'}
                  </Button>
                ) : (
                  <Typography role="alert">
                    Can’t verify this transfer. Refresh to check again.
                  </Typography>
                )}
              </ListItem>
            )
          })}
        </List>
      )}
    </Paper>
  )
}

/* ------------------------------- Route View -------------------------------- */
export default function PeerPayRoute(props: Readonly<PeerPayRouteProps>) {
  const { activeProfile, network, adminOriginator } = useContext(WalletContext)
  const session = JSON.stringify([
    activeProfile?.identityKey,
    activeProfile?.id,
    network,
    adminOriginator
  ])
  return <ProfileTransfers key={session} {...props} />
}

function ProfileTransfers({ defaultRecipient }: Readonly<PeerPayRouteProps>) {
  const { managers, adminOriginator } = useContext(WalletContext)

  const peerPay = useMemo(() => {
    const wc = managers.permissionsManager
    if (!wc) return undefined
    return new PeerPayClient({
      walletClient: wc,
      messageBoxHost: MESSAGEBOX_HOST,
      enableLogging: true,
      originator: adminOriginator
    })
  }, [managers.permissionsManager, adminOriginator])

  const [payments, setPayments] = useState(() => new Map<string, PaymentRow>())
  const [loading, setLoading] = useState(true)
  const [unavailable, setUnavailable] = useState(false)
  const revision = useRef(0)
  const duringRefresh = useRef<Map<string, PaymentRow>>()
  const activeClient = useRef<PeerPayClient>()
  const [snack, setSnack] = useState<{
    open: boolean
    msg: string
    severity: 'info' | 'warning'
  }>({
    open: false,
    msg: '',
    severity: 'info'
  })

  const fetchPayments = useCallback(async () => {
    if (!peerPay || activeClient.current !== peerPay) return
    const current = ++revision.current
    duringRefresh.current = new Map()
    setLoading(true)
    try {
      const list = await peerPay.listIncomingPayments(MESSAGEBOX_HOST)
      if (current !== revision.current) return
      const latest = new Map<string, PaymentRow>()
      for (const payment of list) addPayment(latest, payment)
      for (const [key, row] of duringRefresh.current) latest.set(key, row)
      setPayments(latest)
      setUnavailable(false)
    } catch {
      if (current !== revision.current) return
      setPayments(new Map())
      setUnavailable(true)
    } finally {
      if (current === revision.current) {
        duringRefresh.current = undefined
        setLoading(false)
      }
    }
  }, [peerPay])

  useEffect(() => {
    activeClient.current = peerPay
    void fetchPayments()
    return () => {
      activeClient.current = undefined
      revision.current++
    }
  }, [fetchPayments, peerPay])

  useEffect(() => {
    if (!peerPay) return
    let mounted = true
    void (async () => {
      try {
        await peerPay.initializeConnection()
        if (!mounted) return
        await peerPay.listenForLivePayments({
          overrideHost: MESSAGEBOX_HOST,
          onPayment: payment => {
            if (!mounted) return
            if (duringRefresh.current) {
              addPayment(duringRefresh.current, payment)
            } else {
              setPayments(previous => {
                const next = new Map(previous)
                addPayment(next, payment)
                return next
              })
            }
            setSnack({ open: true, msg: 'Review incoming transfers.', severity: 'info' })
          }
        })
      } catch {
        if (mounted)
          setSnack({
            open: true,
            msg: 'Live payment updates are unavailable.',
            severity: 'warning'
          })
      }
    })()
    return () => {
      mounted = false
      void peerPay.disconnectWebSocket().catch(() => {
        // The screen has already closed. No wallet action is pending here.
      })
    }
  }, [peerPay])

  if (!peerPay) return <Typography role="status">Wallet is not ready.</Typography>

  return (
    <Container maxWidth="sm">
      <Box sx={{ minHeight: '100vh', py: 5 }}>
        <Typography variant="h5" component="h1" sx={{ mb: 2 }}>
          Transfers
        </Typography>

        <Stack spacing={2}>
          <PaymentForm
            peerPay={peerPay}
            onSent={fetchPayments}
            defaultRecipient={defaultRecipient}
          />

          <PaymentList
            payments={payments}
            loading={loading}
            unavailable={unavailable}
            onRefresh={fetchPayments}
            peerPay={peerPay}
          />
        </Stack>

        <Snackbar
          open={snack.open}
          autoHideDuration={3500}
          onClose={() => setSnack(s => ({ ...s, open: false }))}
          anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
        >
          <Alert
            severity={snack.severity}
            onClose={() => setSnack(s => ({ ...s, open: false }))}
            variant="filled"
            sx={{ width: '100%' }}
          >
            {snack.msg}
          </Alert>
        </Snackbar>
      </Box>
    </Container>
  )
}
