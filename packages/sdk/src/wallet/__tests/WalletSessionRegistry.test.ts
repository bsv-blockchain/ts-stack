import { jest } from '@jest/globals'
import { WalletSessionRegistry, type WalletSessionCapture } from '../WalletSessionRegistry.js'
import {
  WALLET_SESSION_PROTOCOL,
  WalletSessionError,
  type WalletSessionRequest
} from '../WalletSession.js'
import type { WalletInterface } from '../Wallet.interfaces.js'

const first = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
const second = '0379be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
const expected: WalletSessionRequest = {
  protocol: WALLET_SESSION_PROTOCOL,
  identityKey: first,
  network: 'mainnet'
}

function fixture() {
  const createAction = jest.fn(async () => ({ txid: 'ab'.repeat(32) }))
  const wallet = { createAction } as unknown as WalletInterface
  let context: WalletSessionCapture = { wallet, identityKey: first, network: 'mainnet', epoch: 1 }
  let time = 1000
  let sequence = 0
  const registry = new WalletSessionRegistry(() => context, {
    now: () => time,
    randomBytes: () => Array(31).fill(0).concat(++sequence)
  })
  return {
    wallet,
    createAction,
    registry,
    set: (update: Partial<WalletSessionCapture>) => {
      context = { ...context, ...update }
    },
    tick: (milliseconds: number) => {
      time += milliseconds
    },
    create: (origin = 'app.example') => registry.create(expected, origin)
  }
}

describe('WalletSessionRegistry', () => {
  it('selects the captured profile and refuses a switch before asynchronous dispatch', async () => {
    const f = fixture()
    const session = f.create()
    const selected = f.registry.resolve(session.sessionToken, 'app.example')
    await selected.createAction({ description: 'Send reviewed payment' })
    f.set({ identityKey: second, epoch: 2, wallet: {} as WalletInterface })
    expect(() => selected.createAction({ description: 'Send reviewed payment' })).toThrow(
      WalletSessionError
    )
    expect(f.createAction).toHaveBeenCalledTimes(1)
    expect(() => f.registry.resolve(session.sessionToken, 'app.example')).toThrow(
      WalletSessionError
    )
  })

  it('refuses a profile switch between method capture and invocation', () => {
    const f = fixture(),
      session = f.create()
    const create = f.registry.resolve(session.sessionToken, 'app.example').createAction
    f.set({ identityKey: second, epoch: 2 })
    expect(() => create({ description: 'Send reviewed payment' })).toThrow(WalletSessionError)
    expect(f.createAction).not.toHaveBeenCalled()
  })

  it.each([
    { identityKey: second },
    { network: 'testnet' as const },
    { epoch: 2 },
    { wallet: {} as WalletInterface }
  ])('refuses a changed context before invocation %j', update => {
    const f = fixture(),
      session = f.create()
    f.set(update)
    expect(() => f.registry.resolve(session.sessionToken, 'app.example')).toThrow(
      WalletSessionError
    )
    expect(f.createAction).not.toHaveBeenCalled()
  })

  it('refuses an older token after a profile changes and changes back', () => {
    const f = fixture(),
      session = f.create()
    f.set({ identityKey: second, epoch: 2 })
    f.set({ identityKey: first, epoch: 3 })
    expect(() => f.registry.resolve(session.sessionToken, 'app.example')).toThrow(
      WalletSessionError
    )
  })

  it('uses the existing hostname originator scope and rejects other origins without invalidating the token', () => {
    const f = fixture(),
      session = f.registry.create(expected, ' App.Example:4321 ', 'https://app.example')
    expect(() =>
      f.registry.resolve(session.sessionToken, 'other.example', 'https://app.example')
    ).toThrow(WalletSessionError)
    expect(
      f.registry.resolve(session.sessionToken, 'app.example:1234', 'https://app.example')
    ).toBe(f.registry.resolve(session.sessionToken, 'app.example', 'https://app.example'))
  })

  it('binds transport origin separately from the permission hostname', () => {
    const f = fixture()
    const secure = f.registry.create(expected, 'app.example', 'https://app.example')
    expect(() =>
      f.registry.resolve(secure.sessionToken, 'app.example', 'http://app.example')
    ).toThrow(WalletSessionError)
    const insecure = f.registry.create(expected, 'app.example', 'http://app.example')
    expect(insecure.sessionToken).not.toBe(secure.sessionToken)
    expect(
      f.registry.resolve(secure.sessionToken, 'app.example', 'https://app.example').createAction
    ).toBeInstanceOf(Function)
  })

  it.each(['', 'x'.repeat(2049), 'https://app.example\n', '\u0000'])(
    'refuses invalid transport scope %j',
    scope => {
      const f = fixture()
      expect(() => f.registry.create(expected, 'app.example', scope)).toThrow(
        expect.objectContaining({ code: 'WALLET_SESSION_INVALID' })
      )
    }
  )

  it('forwards the scoped originator and refuses an override', async () => {
    const f = fixture(),
      session = f.create()
    const wallet = f.registry.resolve(session.sessionToken, 'app.example')
    await wallet.createAction({ description: 'Send reviewed payment' })
    expect(f.createAction).toHaveBeenCalledWith(
      { description: 'Send reviewed payment' },
      'app.example'
    )
    expect(() =>
      wallet.createAction({ description: 'Send reviewed payment' }, 'other.example')
    ).toThrow(WalletSessionError)
    expect(f.createAction).toHaveBeenCalledTimes(1)
  })

  it.each(['', 'ab', 'AB'.repeat(32), 'zz'.repeat(32), '00'.repeat(32)])(
    'refuses malformed or unknown token %s',
    token => {
      const f = fixture()
      f.create()
      expect(() => f.registry.resolve(token, 'app.example')).toThrow(WalletSessionError)
      expect(f.createAction).not.toHaveBeenCalled()
    }
  )

  it('expires at five minutes and permits a new session after expiration', () => {
    const f = fixture(),
      session = f.create()
    expect(session.expiresAt).toBe(301000)
    f.tick(299999)
    expect(f.registry.resolve(session.sessionToken, 'app.example').createAction).toBeInstanceOf(
      Function
    )
    f.tick(1)
    expect(() => f.registry.resolve(session.sessionToken, 'app.example')).toThrow(
      WalletSessionError
    )
    expect(f.registry.resolve(f.create().sessionToken, 'app.example').createAction).toBeInstanceOf(
      Function
    )
  })

  it('limits each origin to eight sessions without evicting a live session', () => {
    const f = fixture()
    const session = f.registry.create(expected, 'app.example', 'https://app.example:1000')
    for (let i = 1; i < 8; i++) {
      f.registry.create(expected, 'app.example', `https://app.example:${1000 + i}`)
    }
    expect(() => f.registry.create(expected, 'app.example', 'https://app.example:1008')).toThrow(
      expect.objectContaining({ code: 'WALLET_SESSION_LIMIT' })
    )
    expect(
      f.registry.resolve(session.sessionToken, 'app.example', 'https://app.example:1000')
        .createAction
    ).toBeInstanceOf(Function)
    expect(f.create('other.example').sessionToken).toHaveLength(64)
    f.tick(300000)
    expect(f.create().sessionToken).toHaveLength(64)
  })

  it('limits all origins to 64 live sessions', () => {
    const f = fixture()
    for (let origin = 0; origin < 8; origin++) {
      for (let session = 0; session < 8; session++) {
        f.registry.create(
          expected,
          `app${origin}.example`,
          `https://app${origin}.example:${1000 + session}`
        )
      }
    }
    expect(() => f.create('another.example')).toThrow(
      expect.objectContaining({ code: 'WALLET_SESSION_LIMIT' })
    )
    f.tick(300000)
    expect(f.create('another.example').sessionToken).toHaveLength(64)
  })

  it('reclaims stale contexts across repeated profile changes without waiting for expiry', () => {
    const f = fixture()
    const tokens: string[] = []
    for (let epoch = 1; epoch <= 12; epoch++) {
      f.set({ epoch })
      const session = f.create()
      tokens.push(session.sessionToken)
      expect(f.registry.resolve(session.sessionToken, 'app.example').createAction).toBeInstanceOf(
        Function
      )
    }
    for (const token of tokens.slice(0, -1)) {
      expect(() => f.registry.resolve(token, 'app.example')).toThrow(WalletSessionError)
    }
    expect(f.createAction).not.toHaveBeenCalled()
  })

  it('reclaims sessions from other origins when the active context changes', () => {
    const f = fixture()
    const old = f.create('other.example')
    f.set({ epoch: 2 })
    f.create()
    f.set({ epoch: 1 })
    expect(() => f.registry.resolve(old.sessionToken, 'other.example')).toThrow(WalletSessionError)
  })

  it('reuses a live session for repeated requests without extending its expiry', () => {
    const f = fixture(),
      session = f.create()
    f.tick(1000)
    for (let i = 0; i < 30; i++) expect(f.create()).toEqual(session)
    f.tick(299000)
    expect(f.create().sessionToken).not.toBe(session.sessionToken)
  })

  it.each(['', 'https://app.example', 'app.example:70000', 'app example'])(
    'refuses invalid origin %s',
    origin => {
      const f = fixture()
      expect(() => f.create(origin)).toThrow(
        expect.objectContaining({ code: 'WALLET_SESSION_INVALID' })
      )
    }
  )

  it.each([NaN, Infinity, -1, Number.MAX_SAFE_INTEGER])('refuses invalid clock %s', now => {
    const registry = new WalletSessionRegistry(
      () => ({
        wallet: {} as WalletInterface,
        identityKey: first,
        network: 'mainnet',
        epoch: 1
      }),
      { now: () => now }
    )
    expect(() => registry.create(expected, 'app.example')).toThrow(
      expect.objectContaining({ code: 'WALLET_SESSION_INVALID' })
    )
  })

  it.each([NaN, -1, '', 'x'.repeat(257), null])('refuses invalid epoch %s', epoch => {
    const registry = new WalletSessionRegistry(() => ({
      wallet: {} as WalletInterface,
      identityKey: first,
      network: 'mainnet',
      epoch: epoch as number
    }))
    expect(() => registry.create(expected, 'app.example')).toThrow(
      expect.objectContaining({ code: 'WALLET_SESSION_INVALID' })
    )
  })

  it('does not let callers mutate stored session metadata', () => {
    const f = fixture(),
      session = f.create()
    const token = session.sessionToken
    session.identityKey = second
    session.expiresAt = Number.MAX_SAFE_INTEGER
    expect(f.registry.resolve(token, 'app.example').createAction).toBeInstanceOf(Function)
    f.tick(300000)
    expect(() => f.registry.resolve(token, 'app.example')).toThrow(WalletSessionError)
  })

  it('clears all sessions without changing ordinary wallet operations', async () => {
    const f = fixture(),
      session = f.create()
    f.registry.clear()
    expect(() => f.registry.resolve(session.sessionToken, 'app.example')).toThrow(
      WalletSessionError
    )
    await f.wallet.createAction({ description: 'Ordinary legacy operation' })
    expect(f.createAction).toHaveBeenCalledTimes(1)
  })

  it('refuses a different requested identity or network before issuing a token', () => {
    const f = fixture()
    expect(() => f.registry.create({ ...expected, identityKey: second }, 'app.example')).toThrow(
      WalletSessionError
    )
    expect(() => f.registry.create({ ...expected, network: 'testnet' }, 'app.example')).toThrow(
      WalletSessionError
    )
    expect(f.createAction).not.toHaveBeenCalled()
  })

  it('copies capture metadata rather than retaining a mutable provider record', () => {
    const wallet = {} as WalletInterface
    const context: WalletSessionCapture = {
      wallet,
      identityKey: first,
      network: 'mainnet',
      epoch: 1
    }
    const registry = new WalletSessionRegistry(() => context)
    const session = registry.create(expected, 'app.example')
    context.epoch = 2
    expect(() => registry.resolve(session.sessionToken, 'app.example')).toThrow(WalletSessionError)
  })

  it('bounds repeated random-token collisions and invalid random output', () => {
    const context: WalletSessionCapture = {
      wallet: {} as WalletInterface,
      identityKey: first,
      network: 'mainnet',
      epoch: 1
    }
    const randomBytes = jest.fn(() => Array(32).fill(1))
    const registry = new WalletSessionRegistry(() => context, { randomBytes })
    registry.create(expected, 'app.example')
    expect(() => registry.create(expected, 'other.example')).toThrow(
      expect.objectContaining({ code: 'WALLET_SESSION_UNAVAILABLE' })
    )
    expect(randomBytes).toHaveBeenCalledTimes(5)
    const invalid = new WalletSessionRegistry(() => context, { randomBytes: () => [256] })
    expect(() => invalid.create(expected, 'app.example')).toThrow(WalletSessionError)
  })
})
