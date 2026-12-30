import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import SpendingAuthorizationList from '../src/components/SpendingAuthorizationList'

vi.mock('../src/WalletContext', async () => {
  const { createContext } = await import('react')
  return { WalletContext: createContext({}) }
})
vi.mock('../src/components/AmountDisplay/ExchangeRateContextProvider', async () => {
  const { createContext } = await import('react')
  return { ExchangeRateContext: createContext({}) }
})

import { WalletContext } from '../src/WalletContext'
import { ExchangeRateContext } from '../src/components/AmountDisplay/ExchangeRateContextProvider'
import type { ContextType } from 'react'

afterEach(cleanup)

async function editor({ existing = true, currency = 'SATS' } = {}) {
  const token = {
    txid: 'existing',
    originator: 'shop.example',
    outputIndex: 0,
    authorizedAmount: 1000
  }
  let tokens = existing ? [token] : []
  const manager = {
    listSpendingAuthorizations: vi.fn(async () => tokens),
    querySpentSince: vi.fn(async () => 34),
    getPublicKey: vi.fn(async () => ({ publicKey: 'alice' })),
    getNetwork: vi.fn(async () => ({ network: 'mainnet' })),
    ensureSpendingAuthorization: vi.fn(async () => true),
    revokePermission: vi.fn(async () => {
      tokens = []
    })
  }
  const settings = { currency }
  const activeProfile = { id: [1], identityKey: 'alice' }
  const rates = {
    satoshisPerUSD: 10000.88,
    eurPerUSD: 0.8,
    gbpPerUSD: 0.5,
    whenUpdated: new Date()
  }
  function view() {
    const context = {
      managers: { permissionsManager: manager },
      settings,
      activeProfile,
      network: 'mainnet',
      adminOriginator: 'wallet.test',
      spendingRequests: []
    }
    return (
      <WalletContext.Provider value={context as unknown as ContextType<typeof WalletContext>}>
        <ExchangeRateContext.Provider
          value={{ ...rates } as ContextType<typeof ExchangeRateContext>}
        >
          <SpendingAuthorizationList app="shop.example" />
        </ExchangeRateContext.Provider>
      </WalletContext.Provider>
    )
  }
  const { rerender } = render(view())
  const input = (await screen.findByRole('textbox')) as HTMLInputElement
  function enter(value: string) {
    fireEvent.change(input, { target: { value } })
  }
  const submit = () => screen.getByRole('button', { name: /Review .*limit/i }) as HTMLButtonElement
  const confirm = () =>
    fireEvent.click(screen.getByRole('button', { name: /remove and continue/i }))
  function noMutation() {
    expect(manager.revokePermission).not.toHaveBeenCalled()
    expect(manager.ensureSpendingAuthorization).not.toHaveBeenCalled()
  }
  return {
    input,
    enter,
    submit,
    confirm,
    noMutation,
    manager,
    rates,
    settings,
    activeProfile,
    token,
    refresh: () => rerender(view())
  }
}

test('fractional sats, exponents, overflow and pasted lines never change the spending limit', async () => {
  const { input, enter, submit, noMutation } = await editor()
  for (const value of ['1.5', '0.49', '1e4', '1,25', '-1', '0', '2100000000000001']) {
    enter(value)
    expect(input.value).toBe(value)
    expect(submit().disabled).toBe(true)
    fireEvent.click(submit())
  }
  enter('250')
  fireEvent.paste(input, { clipboardData: { getData: () => '1\n25' } })
  expect(input.value).toBe('')
  expect(screen.getByText(/single line/i)).toBeTruthy()
  noMutation()
})

test('never rounds a new fiat limit upward and only requests wallet approval', async () => {
  const { enter, submit, manager } = await editor({ existing: false, currency: 'USD' })
  enter('1.00')
  fireEvent.click(submit())
  await waitFor(() =>
    expect(manager.ensureSpendingAuthorization).toHaveBeenCalledWith({
      originator: 'shop.example',
      seekPermission: true,
      satoshis: 10000,
      reason: 'Create a spending limit'
    })
  )
  expect(manager.revokePermission).not.toHaveBeenCalled()
})

test('lowering a cap requires an explicit choice before revocation and separate approval', async () => {
  const { enter, submit, noMutation, manager, confirm, token } = await editor()
  enter('250')
  fireEvent.click(submit())
  noMutation()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  noMutation()
  fireEvent.click(submit())
  confirm()
  await waitFor(() =>
    expect(manager.ensureSpendingAuthorization).toHaveBeenCalledWith({
      originator: 'shop.example',
      seekPermission: true,
      satoshis: 250,
      reason: 'Create a spending limit'
    })
  )
  expect(manager.revokePermission).toHaveBeenCalledExactlyOnceWith(token)
})

test.each(['profile', 'currency', 'rate', 'draft'])(
  'withdraws a lower-cap confirmation on a changed %s',
  async change => {
    const x = await editor({ currency: 'USD' })
    x.enter('0.01')
    fireEvent.click(x.submit())
    expect(screen.getByRole('dialog')).toBeTruthy()
    if (change === 'profile') x.activeProfile.identityKey = 'bob'
    if (change === 'currency') x.settings.currency = 'EUR'
    if (change === 'rate') x.rates.satoshisPerUSD++
    if (change === 'draft') x.enter('1e3')
    x.refresh()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    x.noMutation()
  }
)

test('a changed token is never revoked using the previous decision', async () => {
  const x = await editor()
  x.enter('250')
  fireEvent.click(x.submit())
  x.manager.listSpendingAuthorizations.mockResolvedValue([{ ...x.token, txid: 'replaced' }])
  x.confirm()
  await screen.findByRole('textbox')
  x.noMutation()
})
