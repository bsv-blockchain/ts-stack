import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ThemeProvider, createTheme } from '@mui/material'
import { MemoryRouter } from 'react-router-dom'
import Settings from '../src/pages/Dashboard/Settings'
import Welcome from '../src/pages/Welcome'
import { LockingScript, Transaction } from '@bsv/sdk'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import SpendingAuthorizationHandler from '../src/components/SpendingAuthorizationHandler'
import PasswordHandler from '../src/components/PasswordHandler'
import FundingHandler from '../src/components/FundingHandler'
import { MESSAGEBOX_HOST } from '../src/config'
import PeerPayRoute from '../src/pages/Dashboard/Transfer'
import { PeerPayClient, PeerPaySettlementError } from '@bsv/message-box-client'
import { paymentUnits, transferAmount } from '../src/pages/Dashboard/Transfer/transferAmount'
import { reviewMarker } from '../src/pages/Dashboard/Transfer/sendReview'

const recipientKey = '02' + '22'.repeat(32)
const freeInbox = {
  deliveryFee: 0,
  recipientFee: 0,
  deliveryAgentIdentityKey: '02' + 'ab'.repeat(32)
}

const fixture = vi.hoisted(() => ({
  retrievePassword: undefined as
    | ((reason: string, verify: (value: string) => boolean | Promise<boolean>) => Promise<string>)
    | undefined,
  requestFunding: undefined as
    ((outputs: unknown[], wallet: object, originator: string) => Promise<void>) | undefined,
  profile: 'profile-a',
  grant: vi.fn(),
  deny: vi.fn(),
  advance: vi.fn(),
  spending: [] as Array<{
    description: string
    authorizationAmount: number
    lineItems: Array<{ type: string; description: string; satoshis: number }>
  }>,
  send: vi.fn(),
  relay: vi.fn(),
  save: vi.fn(),
  currency: 'USD',
  rates: {
    fiatFormatIndex: 0,
    satsFormatIndex: 0,
    satoshisPerUSD: 100,
    eurPerUSD: 0.8,
    gbpPerUSD: 0.5,
    whenUpdated: new Date()
  },
  route: vi.fn(),
  quote: vi.fn(),
  markers: new Map<string, string>(),
  list: vi.fn(),
  accept: vi.fn(),
  listen: vi.fn()
}))

vi.mock('../src/WalletContext', async () => {
  const { createContext } = await import('react')
  return {
    WalletContext: createContext({
      get spendingRequests() {
        return fixture.spending.map(request => ({
          ...request,
          requestID: 'spend',
          originator: 'example.com'
        }))
      },
      advanceSpendingQueue: fixture.advance,
      managers: {
        permissionsManager: {
          grantPermission: fixture.grant,
          denyPermission: fixture.deny,
          getPublicKey: async () => ({ publicKey: fixture.profile }),
          getNetwork: async () => ({ network: 'mainnet' })
        },
        walletManager: {
          listProfiles: async () => [
            { id: [1], identityKey: recipientKey, name: 'Savings' },
            { id: [2], identityKey: 'other-profile', name: 'Expenses' }
          ]
        }
      },
      get activeProfile() {
        return { identityKey: fixture.profile }
      },
      updateSettings: fixture.save,
      get settings() {
        return { currency: fixture.currency, permissionMode: 'simple' }
      },
      network: 'mainnet',
      adminOriginator: 'wallet.test',
      setPasswordRetriever: (update: (current: unknown) => typeof fixture.retrievePassword) => {
        fixture.retrievePassword = update(fixture.retrievePassword)
      },
      setWalletFunder: (update: (current: unknown) => typeof fixture.requestFunding) => {
        fixture.requestFunding = update(fixture.requestFunding)
      }
    })
  }
})

vi.mock('../src/UserContext', async () => {
  const { createContext } = await import('react')
  return {
    UserContext: createContext({
      spendingAuthorizationModalOpen: true,
      pageLoaded: true,
      isFocused: async () => true,
      onFocusRequested: async () => {},
      onFocusRelinquished: async () => {}
    })
  }
})

vi.mock('../src/components/AppChip/index.js', () => ({
  default: ({ label }: { label: string }) => <span>{label}</span>
}))
vi.mock('@bsv/wallet-toolbox-client', () => ({
  Services: class {
    async getBsvExchangeRate() {
      return 100
    }
  }
}))

vi.mock('@bsv/message-box-client', async importOriginal => {
  const { PeerPayClient, PeerPaySettlementError } =
    await importOriginal<typeof import('@bsv/message-box-client')>()
  return {
    PeerPaySettlementError,
    // Exercise the client's actual recipient, route and fee checks without a live relay.
    PeerPayClient: class extends PeerPayClient {
      sendLivePayment = fixture.send
      sendPayment = fixture.relay
      resolveHostForRecipient = fixture.route
      getMessageBoxQuote = fixture.quote
      listIncomingPayments = fixture.list
      acceptPayment = fixture.accept
      initializeConnection = async () => {}
      disconnectWebSocket = async () => {}
      listenForLivePayments = fixture.listen
    }
  }
})

vi.mock('../src/pages/Dashboard/Transfer/sendReview', async importOriginal => ({
  ...(await importOriginal<object>()),
  reviewMarker: vi.fn(async (key: string, change?: { expected?: string; next?: string }) => {
    if (change && fixture.markers.get(key) === change.expected) {
      if (change.next) fixture.markers.set(key, change.next)
      else fixture.markers.delete(key)
    }
    return fixture.markers.get(key)
  })
}))

vi.mock('../src/components/AmountDisplay/ExchangeRateContextProvider', async () => {
  const { createContext } = await import('react')
  return { ExchangeRateContext: createContext(fixture.rates) }
})

beforeEach(() => {
  fixture.grant.mockReset()
  fixture.deny.mockReset()
  fixture.advance.mockReset()
  fixture.spending = []
  fixture.save.mockReset()
  fixture.currency = 'USD'
  fixture.rates.satoshisPerUSD = 100
  fixture.rates.whenUpdated = new Date()
  fixture.profile = 'profile-a'
  fixture.markers.clear()
  fixture.send.mockReset()
  fixture.relay.mockReset()
  fixture.route.mockReset().mockResolvedValue('https://relay.example.org')
  fixture.quote.mockReset().mockResolvedValue(freeInbox)
  fixture.list.mockReset().mockResolvedValue([])
  fixture.accept.mockReset()
  fixture.listen.mockReset()
})
afterEach(cleanup)

test('queues password requests and ignores a canceled verification that finishes late', async () => {
  render(<PasswordHandler />)
  const slow = Promise.withResolvers<boolean>()
  let first!: Promise<string>
  let second!: Promise<string>
  await act(async () => {
    first = fixture.retrievePassword!('First request', () => slow.promise).catch(
      error => error.message
    )
    second = fixture.retrievePassword!('Second request', value => value === 'second password')
  })
  expect(screen.getByText('First request')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'first password' } })
  fireEvent.click(screen.getByRole('button', { name: 'OK' }))
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(await first).toMatch(/closed password dialog/)
  expect(screen.getByText('Second request')).toBeTruthy()
  await act(async () => slow.resolve(true))
  expect((screen.getByLabelText('Password') as HTMLInputElement).value).toBe('')
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'second password' } })
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'OK' })))
  expect(await second).toBe('second password')
})

test('lets registration continue when funding is skipped without internalizing payment', async () => {
  render(<FundingHandler />)
  const internalizeAction = vi.fn()
  let funding!: Promise<void>
  await act(async () => {
    funding = fixture.requestFunding!(
      [],
      {
        getPublicKey: async () => ({ publicKey: 'test identity' }),
        internalizeAction
      },
      'wallet.test'
    )
  })
  fireEvent.click(screen.getByRole('button', { name: 'Skip for now' }))
  await expect(funding).resolves.toBeUndefined()
  expect(internalizeAction).not.toHaveBeenCalled()
})

test('checks the inbox both profiles use, keeps one send in flight and clears the amount on success', async () => {
  const payment = Promise.withResolvers<void>()
  fixture.relay.mockReturnValueOnce(payment.promise)
  render(<PeerPayRoute defaultRecipient={recipientKey} />)
  const input = screen.getByLabelText(/Enter Amount/i) as HTMLInputElement
  const send = screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement
  fireEvent.change(input, { target: { value: '2' } })
  await waitFor(() => expect(send.disabled).toBe(false))
  await act(async () => {
    fireEvent.click(send)
    fireEvent.click(send)
  })
  await waitFor(() =>
    expect(fixture.relay.mock.calls).toEqual([
      [{ recipient: recipientKey, amount: 200 }, MESSAGEBOX_HOST]
    ])
  )
  expect(fixture.route).not.toHaveBeenCalled()
  expect(fixture.list).toHaveBeenCalledWith(MESSAGEBOX_HOST)
  expect(fixture.listen).toHaveBeenCalledWith(
    expect.objectContaining({ overrideHost: MESSAGEBOX_HOST })
  )
  expect(fixture.quote.mock.calls).toEqual([
    [{ recipient: recipientKey, messageBox: 'payment_inbox' }, MESSAGEBOX_HOST]
  ])
  await act(async () => payment.resolve())
  expect(input.value).toBe('')
  expect(send.disabled).toBe(true)
  fireEvent.click(send)
  expect(fixture.relay).toHaveBeenCalledTimes(1)
})

function notice(amount: number, sender = '02' + 'ab'.repeat(32)) {
  const payment = new Transaction()
  payment.addOutput({ satoshis: amount, lockingScript: LockingScript.fromHex('51') })
  return {
    messageId: 'shared',
    sender,
    token: { amount, transaction: payment.toAtomicBEEF(true), outputIndex: 0 }
  }
}

test('requires a new decision when the selected payment is replaced during receipt', async () => {
  const first = notice(29)
  const replacement = notice(71, '03' + 'cd'.repeat(32))
  fixture.list.mockResolvedValueOnce([first]).mockResolvedValue([replacement])
  fixture.accept.mockRejectedValueOnce(new Error('Selected payment changed'))
  render(<PeerPayRoute />)
  fireEvent.click(await screen.findByRole('button', { name: /receive/i }))
  await screen.findByText('71 sats')
  expect(fixture.accept).toHaveBeenCalledTimes(1)
  expect(fixture.accept.mock.calls[0][0]).toBe(first)
  expect(screen.getByRole('alert').textContent).toMatch(/check your wallet/i)
  expect(screen.queryByText('29 sats')).toBeNull()
  fixture.accept.mockResolvedValueOnce({ paymentResult: { accepted: true } })
  fireEvent.click(screen.getByRole('button', { name: /receive 71 sats/i }))
  await screen.findByText('Received 71 sats.')
  expect(fixture.accept.mock.calls[1][0]).toBe(replacement)
})

test('keeps a wallet-confirmed transfer received when the relay is offline or redelivers it', async () => {
  const first = notice(29)
  const sameOutput = { ...notice(29), messageId: 'new-notice' }
  fixture.list
    .mockResolvedValueOnce([first])
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue([sameOutput])
  const receipt = Promise.withResolvers<{ paymentResult: { accepted: boolean } }>()
  fixture.accept.mockReturnValueOnce(receipt.promise)
  render(<PeerPayRoute />)
  const receive = await screen.findByRole('button', { name: /receive 29 sats/i })
  fireEvent.click(receive)
  fireEvent.click(receive)
  expect(fixture.accept).toHaveBeenCalledTimes(1)
  expect((screen.getByRole('button', { name: 'Refresh' }) as HTMLButtonElement).disabled).toBe(true)
  await act(async () => receipt.resolve({ paymentResult: { accepted: true } }))
  expect(screen.getByRole('status').textContent).toContain('Received 29 sats.')
  expect(screen.getByRole('alert').textContent).toMatch(/couldn’t load/i)
  expect(screen.queryByText('Nothing to receive.')).toBeNull()
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Refresh' })))
  expect(screen.getByText('Nothing to receive.')).toBeTruthy()
  expect(screen.queryByRole('button', { name: /receive/i })).toBeNull()
  expect(fixture.accept).toHaveBeenCalledTimes(1)
})

test('does not infer receipt from an empty inbox after a missing wallet confirmation', async () => {
  fixture.list.mockResolvedValueOnce([notice(29)])
  fixture.accept.mockResolvedValueOnce({ paymentResult: { accepted: false } })
  render(<PeerPayRoute />)
  fireEvent.click(await screen.findByRole('button', { name: /receive 29 sats/i }))
  expect((await screen.findByRole('alert')).textContent).toMatch(/check your wallet/i)
  expect(screen.queryByText('Nothing to receive.')).toBeNull()
  expect(screen.getByRole('alert').textContent).toMatch(/don’t ask for another payment/i)
  expect(screen.queryByText('Received 29 sats.')).toBeNull()
  expect(fixture.accept).toHaveBeenCalledTimes(1)
})

test('retains both outputs when a live update shares a listed ID and removes duplicate notices', async () => {
  const first = notice(29)
  const replacement = notice(71)
  const delayed = Promise.withResolvers<(typeof first)[]>()
  fixture.list.mockReturnValueOnce(delayed.promise).mockResolvedValue([replacement])
  render(<PeerPayRoute />)
  await waitFor(() => expect(fixture.listen).toHaveBeenCalledTimes(1))
  await act(async () => fixture.listen.mock.calls[0][0].onPayment(replacement))
  await act(async () => delayed.resolve([first]))
  await act(async () => fixture.listen.mock.calls[0][0].onPayment(replacement))
  expect(screen.getByRole('button', { name: /receive 29 sats/i })).toBeTruthy()
  expect(screen.getByRole('button', { name: /receive 71 sats/i })).toBeTruthy()
  expect(fixture.accept).not.toHaveBeenCalled()
})

test('keeps an unreadable transfer unavailable while another can still be reviewed', async () => {
  const broken = notice(29)
  broken.token.transaction = [1, 2]
  const mismatched = notice(71)
  mismatched.token.amount = 31
  fixture.list.mockResolvedValueOnce([
    broken,
    { ...mismatched, messageId: 'wrong' },
    { ...notice(71), messageId: 'second' }
  ])
  render(<PeerPayRoute />)
  expect(await screen.findAllByText(/verify this transfer/i)).toHaveLength(2)
  expect(screen.queryByRole('button', { name: /receive 31 sats/i })).toBeNull()
  expect(screen.queryByRole('button', { name: /receive 29 sats/i })).toBeNull()
  expect(screen.getByRole('button', { name: /receive 71 sats/i })).toBeTruthy()
  expect(fixture.accept).not.toHaveBeenCalled()
})

test('does not retain one profile’s confirmation or suppress another profile’s list', async () => {
  fixture.list.mockResolvedValue([notice(29)])
  fixture.accept.mockResolvedValue({ paymentResult: { accepted: true } })
  const view = render(<PeerPayRoute />)
  fireEvent.click(await screen.findByRole('button', { name: /receive 29 sats/i }))
  await screen.findByText('Received 29 sats.')
  fixture.profile = 'profile-b'
  view.rerender(<PeerPayRoute />)
  expect(screen.queryByText('Received 29 sats.')).toBeNull()
  expect(await screen.findByRole('button', { name: /receive 29 sats/i })).toBeTruthy()
  expect(fixture.accept).toHaveBeenCalledTimes(1)
})

test('discards a late receipt and live message after changing profiles without refreshing the old inbox', async () => {
  const receipt = Promise.withResolvers<{ paymentResult: { accepted: boolean } }>()
  fixture.list.mockResolvedValueOnce([notice(29)]).mockResolvedValue([notice(71)])
  fixture.accept.mockReturnValueOnce(receipt.promise)
  const view = render(<PeerPayRoute />)
  fireEvent.click(await screen.findByRole('button', { name: /receive 29 sats/i }))
  const onOldPayment = fixture.listen.mock.calls[0][0].onPayment
  fixture.profile = 'profile-b'
  view.rerender(<PeerPayRoute />)
  await act(async () => receipt.resolve({ paymentResult: { accepted: true } }))
  await act(async () => onOldPayment(notice(91)))
  expect(screen.queryByText('Received 29 sats.')).toBeNull()
  expect(screen.queryByText('91 sats')).toBeNull()
  expect(await screen.findByRole('button', { name: /receive 71 sats/i })).toBeTruthy()
  expect(fixture.list).toHaveBeenCalledTimes(2)
})

async function startSend(recipient = recipientKey) {
  const view = render(<PeerPayRoute defaultRecipient={recipient} />)
  const input = screen.getByLabelText(/Enter Amount/i) as HTMLInputElement
  const send = screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement
  fireEvent.change(input, { target: { value: '2' } })
  await waitFor(() => expect(send.disabled).toBe(false))
  return { view, send, input }
}

test('does not offer to pay again when the relay reply is lost, including after reopening', async () => {
  const lost = async () => {
    throw new Error('Relay disconnected')
  }
  fixture.relay.mockImplementationOnce(lost)
  const { view, send } = await startSend()
  await act(async () => fireEvent.click(send))
  fireEvent.click(send)
  expect(fixture.send).not.toHaveBeenCalled()
  expect(fixture.relay).toHaveBeenCalledTimes(1)
  expect((await screen.findByRole('alert')).textContent).toMatch(/don’t send again/i)
  view.unmount()
  render(<PeerPayRoute defaultRecipient={recipientKey} />)
  expect((await screen.findByRole('alert')).textContent).toMatch(/don’t send again/i)
  expect(screen.getByRole('heading', { name: 'Incoming transfers' })).toBeTruthy()
  expect(await screen.findByText('Nothing to receive.')).toBeTruthy()
  expect(screen.queryByText('No pending transfers.')).toBeNull()
})

test('does not claim credit on relay acknowledgement', async () => {
  const { send } = await startSend()
  await act(async () => fireEvent.click(send))
  expect((await screen.findByRole('status')).textContent).toMatch(/inbox/i)
})

test.each(['key-derivation', 'wallet-create'])(
  'lets the customer retry after a pre-signing stop at %s',
  async stage => {
    fixture.relay.mockRejectedValueOnce(
      new PeerPaySettlementError('Stopped', 'brc29.build_failed', stage)
    )
    const { send } = await startSend()
    await act(async () => fireEvent.click(send))
    expect((await screen.findByRole('status')).textContent).toMatch(/before signing/i)
    expect(send.disabled).toBe(false)
    expect(fixture.markers.size).toBe(0)
    await act(async () => fireEvent.click(send))
    expect((await screen.findByRole('status')).textContent).toMatch(/inbox/i)
  }
)

test('preserves an ambiguous signing result across profile changes and clears only on review', async () => {
  fixture.relay.mockRejectedValueOnce(
    new PeerPaySettlementError('Permission denied', 'brc29.build_failed', 'wallet-sign')
  )
  const { send, view } = await startSend()
  await act(async () => fireEvent.click(send))
  expect(send.disabled).toBe(true)
  expect(fixture.markers.size).toBe(1)
  view.unmount()
  const other = await startSend('other-profile')
  expect(other.send.disabled).toBe(false)
  other.view.unmount()
  render(<PeerPayRoute defaultRecipient={recipientKey} />)
  const review = await screen.findByRole('button', { name: /verified receipt/i })
  await act(async () => fireEvent.click(review))
  expect(fixture.markers.size).toBe(0)
  expect(fixture.relay).toHaveBeenCalledTimes(1)
  expect((screen.getByLabelText(/Enter Amount/i) as HTMLInputElement).value).toBe('')
})

test('does not send when a reminder cannot be saved', async () => {
  const { send } = await startSend()
  vi.mocked(reviewMarker).mockRejectedValueOnce(new Error('Storage unavailable'))
  await act(async () => fireEvent.click(send))
  expect((await screen.findByRole('alert')).textContent).toMatch(/check previous/i)
  expect(send.disabled).toBe(true)
  expect(fixture.relay).not.toHaveBeenCalled()
})

test.each([
  ['blocked recipient', -1, 0],
  ['recipient fee', 1, 0],
  ['delivery fee', 0, 1]
] as const)(
  'stops before funding for a %s and rechecks only on a new Send',
  async (_, recipientFee, deliveryFee) => {
    const { send, input } = await startSend()
    fixture.quote.mockResolvedValueOnce({ ...freeInbox, recipientFee, deliveryFee })
    await act(async () => fireEvent.click(send))
    expect((await screen.findByRole('status')).textContent).toMatch(/no payment was sent/i)
    expect(fixture.relay).not.toHaveBeenCalled()
    expect(fixture.send).not.toHaveBeenCalled()
    expect(fixture.markers.size).toBe(0)
    expect(input.value).toBe('2')
    expect(send.disabled).toBe(false)
    await act(async () => fireEvent.click(send))
    expect(fixture.quote).toHaveBeenCalledTimes(2)
    expect(fixture.relay).toHaveBeenCalledExactlyOnceWith(
      { recipient: recipientKey, amount: 200 },
      MESSAGEBOX_HOST
    )
  }
)

test('leaves an unavailable inbox editable and never starts payment', async () => {
  const { send } = await startSend()
  fixture.quote.mockRejectedValueOnce(new Error('Declined'))
  await act(async () => fireEvent.click(send))
  expect((await screen.findByRole('status')).textContent).toMatch(
    /no payment was sent.*inbox.*try again/i
  )
  expect(send.disabled).toBe(false)
  expect(fixture.markers.size).toBe(0)
  expect(fixture.relay).not.toHaveBeenCalled()
})

test('refuses a different inbox even if the check returned successfully', async () => {
  const { send } = await startSend()
  const check = vi.spyOn(PeerPayClient.prototype, 'preflightPayment')
  try {
    check.mockResolvedValueOnce('https://relay.example.org')
    await act(async () => fireEvent.click(send))
    expect(check).toHaveBeenCalledWith(recipientKey, MESSAGEBOX_HOST)
    expect(fixture.relay).not.toHaveBeenCalled()
    expect(fixture.markers.size).toBe(0)
    expect((await screen.findByRole('status')).textContent).toMatch(/no payment was sent/i)
  } finally {
    check.mockRestore()
  }
})

test('does not begin sending after a profile switch during the inbox check', async () => {
  const pending = Promise.withResolvers<typeof freeInbox>()
  fixture.quote.mockReturnValueOnce(pending.promise)
  const { send, view } = await startSend()
  await act(async () => fireEvent.click(send))
  fixture.profile = 'profile-b'
  view.rerender(<PeerPayRoute defaultRecipient={recipientKey} />)
  await act(async () => pending.resolve(freeInbox))
  expect(fixture.relay).not.toHaveBeenCalled()
  expect(fixture.markers.size).toBe(0)
  expect(screen.queryByRole('alert')).toBeNull()
})

test('preserves invalid amount text and disables sending rather than reinterpreting it', async () => {
  const { send, input } = await startSend()
  for (const raw of [
    '1,25',
    '1,000.00',
    '-1.25',
    '0x10',
    '1e3',
    ' 2 ',
    '1 2.50',
    '1.2.5',
    '1.',
    '0',
    'NaN',
    'Infinity',
    '2500000000000000'
  ]) {
    await act(async () => fireEvent.change(input, { target: { value: raw } }))
    expect(input.value).toBe(raw)
    expect(send.disabled).toBe(true)
    expect(input.getAttribute('aria-invalid')).toBe('true')
  }
  expect(fixture.relay).not.toHaveBeenCalled()
})

test('uses the wallet unit and rejects overprecision, grouping, signs and excessive amounts', () => {
  const units = (code?: string) => paymentUnits(code, 'mainnet', fixture.rates)
  const read = (raw: string, code?: string, decimal = '.') =>
    transferAmount(raw, units(code), decimal).amount
  expect(read('29')).toBe(29)
  expect(read('29.0', 'SATS')).toBeUndefined()
  expect(read('2100000000000000', 'SATS')).toBe(2100000000000000)
  expect(read('2100000000000001', 'SATS')).toBeUndefined()
  expect(read('0.00000029', 'BSV')).toBe(29)
  expect(read('0,00000029', 'BSV', ',')).toBe(29)
  expect(read('20999999.99999999', 'BSV')).toBe(2099999999999999)
  expect(read('21000000.00000001', 'BSV')).toBeUndefined()
  expect(read('1.000000001', 'BSV')).toBeUndefined()
  expect(read('1,25', 'EUR', ',')).toBe(156)
  expect(read('1.25', 'EUR', ',')).toBeUndefined()
  expect(read('1,000', 'GBP', ',')).toBeUndefined()
  expect(read('1.25', 'GBP')).toBe(250)
  expect(read('1.250', 'USD')).toBeUndefined()
  expect(read('1', 'GDP')).toBeUndefined()
  expect(
    transferAmount('1', paymentUnits('GDP', 'testnet', fixture.rates), '.').amount
  ).toBeUndefined()
  expect(read('2'.repeat(10000), 'SATS')).toBeUndefined()
  expect(paymentUnits('BSV', 'testnet', fixture.rates).label).toBe('test BSV')
  expect(paymentUnits('USD', 'testnet', fixture.rates).label).toBe('test sats')
})

test('does not silently change an active amount after a settings change or new rate', async () => {
  const { input, send, view } = await startSend()
  fixture.rates.satoshisPerUSD = 141.9
  view.rerender(<PeerPayRoute defaultRecipient={recipientKey} />)
  expect(send.disabled).toBe(true)
  expect(input.value).toBe('2')
  expect(screen.getByText(/rate changed/i)).toBeTruthy()
  fireEvent.change(input, { target: { value: '3' } })
  expect(send.disabled).toBe(false)
  expect(screen.getByText(/425 sats/)).toBeTruthy()
  fixture.currency = 'BSV'
  view.rerender(<PeerPayRoute defaultRecipient={recipientKey} />)
  expect(send.disabled).toBe(true)
  fireEvent.change(input, { target: { value: '0.00000029' } })
  await act(async () => fireEvent.click(send))
  expect(fixture.relay.mock.calls[0][0].amount).toBe(29)
})

test('does not fund after the quoted rate changes during the inbox check', async () => {
  const pending = Promise.withResolvers<typeof freeInbox>()
  fixture.quote.mockReturnValueOnce(pending.promise)
  const { send, view } = await startSend()
  await act(async () => fireEvent.click(send))
  fixture.rates.satoshisPerUSD = 101
  view.rerender(<PeerPayRoute defaultRecipient={recipientKey} />)
  await act(async () => pending.resolve(freeInbox))
  expect(fixture.relay).not.toHaveBeenCalled()
  expect(fixture.markers.size).toBe(0)
  expect(send.disabled).toBe(true)
})

test('rejects stale or unavailable quotes and never rounds a conversion into a larger spend', () => {
  const usd = (sats: number, age = 0) =>
    paymentUnits('USD', 'mainnet', {
      ...fixture.rates,
      satoshisPerUSD: sats,
      whenUpdated: new Date(Date.now() - age)
    })
  for (const rate of [
    0,
    -1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.MIN_VALUE,
    Number.MAX_VALUE
  ]) {
    expect(transferAmount('1.00', usd(rate), '.').amount).toBeUndefined()
  }
  expect(transferAmount('1.00', usd(7500000, 300001), '.').amount).toBeUndefined()
  expect(transferAmount('1.00', usd(7500000, -5000), '.').amount).toBeUndefined()
  expect(transferAmount('0.01', usd(49), '.').amount).toBeUndefined()
  expect(transferAmount('0.29', usd(100), '.').amount).toBe(29)
  expect(transferAmount('0.01', usd(7290041.1), '.').amount).toBe(72900)
})

test('never joins pasted lines into a single larger amount', async () => {
  const { input, send } = await startSend()
  fireEvent.paste(input, { clipboardData: { getData: () => '1\n25' } })
  expect(send.disabled).toBe(true)
  expect(input.value).toBe('')
  expect(screen.getByText(/single line/i)).toBeTruthy()
  expect(fixture.relay).not.toHaveBeenCalled()
})

test('disables an open quote when its validity window ends', async () => {
  vi.useFakeTimers()
  try {
    render(<PeerPayRoute defaultRecipient={recipientKey} />)
    const input = screen.getByLabelText(/Enter Amount/i)
    const send = screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement
    await act(async () => fireEvent.change(input, { target: { value: '1.00' } }))
    expect(send.disabled).toBe(false)
    await act(async () => vi.advanceTimersByTimeAsync(300001))
    expect(send.disabled).toBe(true)
    expect(screen.getByText(/exchange rate is unavailable/)).toBeTruthy()
    expect(fixture.relay).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
  }
})

test('choosing British pounds at setup saves GBP and preserves other preferences', async () => {
  fixture.currency = 'GDP'
  render(
    <ThemeProvider theme={createTheme()}>
      <MemoryRouter>
        <Welcome />
      </MemoryRouter>
    </ThemeProvider>
  )
  const proceed = screen.getByRole('button', { name: /view dashboard/i }) as HTMLButtonElement
  expect(proceed.disabled).toBe(true)
  expect(fixture.save).not.toHaveBeenCalled()
  const pounds = screen.getByRole('button', { name: /GBP/ })
  fireEvent.click(pounds)
  expect(pounds.getAttribute('aria-pressed')).toBe('true')
  await act(async () => fireEvent.click(proceed))
  expect(fixture.save).toHaveBeenCalledWith(
    expect.objectContaining({ currency: 'GBP', permissionMode: 'simple' })
  )
})

test('requires the owner to correct a legacy GDP preference before entering a transfer', async () => {
  fixture.currency = 'GDP'
  const view = render(<PeerPayRoute defaultRecipient={recipientKey} />)
  expect(screen.getByText(/Settings.*GBP/i)).toBeTruthy()
  expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true)
  expect(fixture.save).not.toHaveBeenCalled()
  expect(fixture.relay).not.toHaveBeenCalled()
  view.unmount()
  render(
    <ThemeProvider theme={createTheme()}>
      <Settings />
    </ThemeProvider>
  )
  const pounds = screen.getByRole('button', { name: /GBP/ })
  expect(pounds.getAttribute('aria-pressed')).toBe('false')
  expect(fixture.save).not.toHaveBeenCalled()
  fixture.save.mockRejectedValueOnce(new Error('Declined'))
  await act(async () => fireEvent.click(pounds))
  expect(pounds.getAttribute('aria-pressed')).toBe('false')
  expect(screen.getByText(/Choose your currency again/i)).toBeTruthy()
  const pending = Promise.withResolvers<void>()
  fixture.save.mockReturnValueOnce(pending.promise)
  await act(async () => fireEvent.click(pounds))
  expect(screen.getByRole('progressbar', { name: 'Saving preferences' })).toBeTruthy()
  expect(pounds.getAttribute('aria-pressed')).toBe('false')
  await act(async () => pending.resolve())
  expect(screen.queryByRole('progressbar')).toBeNull()
  expect(fixture.save).toHaveBeenCalledWith({ currency: 'GBP', permissionMode: 'simple' })
  expect(fixture.relay).not.toHaveBeenCalled()
})

function renderSpending(
  description: string,
  lineItems: (typeof fixture.spending)[number]['lineItems'],
  authorizationAmount: number,
  currency = 'SATS'
) {
  fixture.currency = currency
  fixture.spending = [{ description, authorizationAmount, lineItems }]
  render(
    <ThemeProvider theme={createTheme()}>
      <SpendingAuthorizationHandler />
    </ThemeProvider>
  )
}

const limitRequests = [
  ['Create a spending limit', 'Set Limit'],
  ['Increase spending limit', 'Approve Increase']
] as const

test.each([0, -1, 1.5, Number.NaN, 2_100_000_000_000_001, '1e3', true])(
  'allows only denial of a malformed payment or limit amount %s',
  async value => {
    renderSpending('Create a spending limit', [], value as number)
    expect(screen.getByRole('alert').textContent).toMatch(/amount/i)
    expect(screen.queryByRole('button', { name: /Set Limit|Spend once|Allow up to/i })).toBeNull()
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Deny' })))
    expect(fixture.grant).not.toHaveBeenCalled()
    expect(fixture.deny.mock.calls).toEqual([['spend']])
  }
)

test.each(limitRequests)(
  'a payment named %s keeps the one-time decision and deducts credits',
  async description => {
    renderSpending(
      description,
      [
        { type: 'input', description: 'Returned deposit', satoshis: 25 },
        { type: 'output', description: 'Article', satoshis: 100 },
        { type: 'fee', description: 'Network fee', satoshis: 2 },
        { type: 'output', description: 'Storage service charge', satoshis: 10 }
      ],
      87
    )
    expect(screen.getByText('Spending Request')).toBeTruthy()
    expect(screen.getByRole('row', { name: /credit.*Returned deposit.*-25 sat/i })).toBeTruthy()
    expect(screen.getByRole('row', { name: /Article.*100 sat/i })).toBeTruthy()
    expect(screen.getByRole('row', { name: /Network fee.*2 sat/i })).toBeTruthy()
    expect(screen.getByRole('row', { name: /Storage service charge.*10 sat/i })).toBeTruthy()
    expect(screen.getByRole('row', { name: /Total.*87 sat/i })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Set Limit|Approve Increase/ })).toBeNull()
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /^Spend once$/ })))
    expect(fixture.grant.mock.calls).toEqual([
      [{ requestID: 'spend', ephemeral: true, amount: undefined }]
    ])
    expect(fixture.advance).toHaveBeenCalledTimes(1)
  }
)

test.each(limitRequests)(
  'the limit editor still supports %s with no payment lines',
  async (description, action) => {
    renderSpending(description, [], 150)
    expect(screen.queryByRole('table')).toBeNull()
    await act(async () => fireEvent.click(screen.getByRole('button', { name: action })))
    expect(fixture.grant.mock.calls).toEqual([
      [{ requestID: 'spend', ephemeral: false, amount: 150 }]
    ])
    expect(fixture.advance).toHaveBeenCalledTimes(1)
  }
)

test('shows an applied input credit on a payment with an ordinary reason', async () => {
  renderSpending(
    'Read an article',
    [
      { type: 'input', description: 'Returned deposit', satoshis: 25 },
      { type: 'output', description: 'Article', satoshis: 100 },
      { type: 'fee', description: 'Network fee', satoshis: 2 }
    ],
    77
  )
  expect(screen.getByRole('row', { name: /credit.*Returned deposit.*-25 sat/i })).toBeTruthy()
  expect(screen.getByRole('row', { name: /Total.*77 sat/i })).toBeTruthy()
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Deny' })))
  expect(fixture.grant).not.toHaveBeenCalled()
  expect(fixture.deny.mock.calls).toEqual([['spend']])
})

test('shows the exact payment without a fiat quote and only saves an explicitly chosen monthly limit', async () => {
  fixture.rates.satoshisPerUSD = Number.NaN
  renderSpending(
    'Read an article',
    [{ type: 'output', description: 'Article', satoshis: 100 }],
    100,
    'USD'
  )
  expect(screen.getByRole('row', { name: /Total.*100 sat/i })).toBeTruthy()
  expect(fixture.grant).not.toHaveBeenCalled()
  const limit = await screen.findByRole('button', { name: /Allow up to 5,000,000 sats per month/i })
  await act(async () => fireEvent.click(limit))
  expect(fixture.grant.mock.calls).toEqual([
    [{ requestID: 'spend', ephemeral: false, amount: 5000000 }]
  ])
})

test('keeps fractional BSV credits and totals legible without grouping the decimal digits', async () => {
  renderSpending(
    'Read an article',
    [
      { type: 'input', description: 'Returned deposit', satoshis: 25 },
      { type: 'output', description: 'Article', satoshis: 100 }
    ],
    75,
    'BSV'
  )
  expect(
    screen.getByRole('row', { name: /credit.*Returned deposit.*-0\.00000025 BSV/i })
  ).toBeTruthy()
  expect(screen.getByRole('row', { name: /Total.*0\.00000075 BSV/i })).toBeTruthy()
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Deny' })))
})
