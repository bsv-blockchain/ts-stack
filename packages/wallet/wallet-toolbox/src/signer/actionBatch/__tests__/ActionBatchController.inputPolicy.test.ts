import { Beef, Script, Transaction } from '@bsv/sdk'
import type { ValidCreateActionArgs } from '@bsv/sdk/wallet/validationHelpers'
import type { Wallet } from '../../../Wallet'
import { WERR_INVALID_PARAMETER } from '../../../sdk/WERR_errors'
import { ActionBatchController, ActionBatchWorkspace } from '../ActionBatchWorkspace'

function controller(options?: { available?: boolean; hook?: unknown }): ActionBatchController {
  const wallet = {
    storage: {
      isAvailable: () => options?.available !== false,
      getActive: () => ({ validateResolvedActionInput: options?.hook })
    }
  } as unknown as Wallet
  return new ActionBatchController(wallet, 'auto')
}

function args(overrides: Record<string, unknown> = {}): ValidCreateActionArgs {
  return {
    isNewTx: true,
    isNoSend: true,
    inputs: [],
    ...overrides
  } as ValidCreateActionArgs
}

describe('ActionBatchController input policy', () => {
  test('leaves the batch for a non-new, admin, or hooked explicit action', async () => {
    const idle = controller()
    const begin = jest.spyOn(idle as unknown as { begin: () => Promise<unknown> }, 'begin')
    await expect(idle.plan(args({ isNewTx: false }))).resolves.toBeUndefined()
    await expect(idle.plan(args({ isAdminOriginator: true }))).resolves.toBeUndefined()
    const hooked = controller({ hook: () => undefined })
    await expect(hooked.plan(args({ inputs: [{}] }))).resolves.toBeUndefined()
    expect(begin).not.toHaveBeenCalled()
  })

  test('asks storage only when it is available and the hook is a function', async () => {
    const unavailable = controller({ available: false, hook: () => undefined })
    const unavailableBegin = jest
      .spyOn(unavailable as unknown as { begin: () => Promise<unknown> }, 'begin')
      .mockResolvedValue(undefined)
    await expect(unavailable.plan(args({ inputs: [{}] }))).resolves.toBeUndefined()
    expect(unavailableBegin).toHaveBeenCalledTimes(1)

    const notAFunction = controller({ hook: 'present' })
    jest.spyOn(notAFunction as unknown as { begin: () => Promise<unknown> }, 'begin').mockResolvedValue(undefined)
    await expect(notAFunction.plan(args({ inputs: [{}] }))).resolves.toBeUndefined()

    const outputsOnly = controller({ hook: () => undefined })
    const outputsBegin = jest
      .spyOn(outputsOnly as unknown as { begin: () => Promise<unknown> }, 'begin')
      .mockResolvedValue(undefined)
    await expect(outputsOnly.plan(args())).resolves.toBeUndefined()
    expect(outputsBegin).toHaveBeenCalledTimes(1)
  })

  test('falls back when a joined action is outside the workspace or the hook refuses it', async () => {
    const outside = controller()
    ;(outside as unknown as { workspace: { references: () => boolean } }).workspace = { references: () => false }
    await expect(outside.plan(args())).resolves.toBeUndefined()

    const refused = controller()
    const recover = jest.spyOn(refused as unknown as { recover: () => Promise<unknown> }, 'recover')
    const install = (): { abort: jest.Mock; commit: jest.Mock } => {
      const workspace = {
        references: () => true,
        planned: new Map(),
        actions: [{ txid: 'staged' }],
        abort: jest.fn().mockResolvedValue(undefined),
        commit: jest.fn().mockResolvedValue(undefined)
      }
      ;(refused as unknown as { workspace: typeof workspace }).workspace = workspace
      return workspace
    }
    const settled = install()
    recover.mockRejectedValueOnce(new WERR_INVALID_PARAMETER('resolvedInputHook', 'legacy'))
    await expect(refused.plan(args())).resolves.toBeUndefined()
    expect(settled.commit).toHaveBeenCalledWith([], false)
    expect((refused as unknown as { workspace?: unknown }).workspace).toBeUndefined()

    const wrappedWorkspace = install()
    const wrapped = new Error('wrapped')
    Object.assign(wrapped, { code: 'WERR_INVALID_PARAMETER', parameter: 'resolvedInputHook' })
    recover.mockRejectedValueOnce(wrapped)
    await expect(refused.plan(args())).resolves.toBeUndefined()
    expect(wrappedWorkspace.commit).toHaveBeenCalledWith([], false)

    const unsigned = {
      references: () => true,
      planned: new Map([['pending', {}]]),
      actions: [],
      abort: jest.fn().mockResolvedValue(undefined),
      commit: jest.fn()
    }
    ;(refused as unknown as { workspace: typeof unsigned }).workspace = unsigned
    recover.mockRejectedValueOnce(new WERR_INVALID_PARAMETER('resolvedInputHook', 'legacy'))
    await expect(refused.plan(args())).rejects.toThrow('sign or abort pending actions first')
    expect(unsigned.abort).not.toHaveBeenCalled()
    expect(unsigned.commit).not.toHaveBeenCalled()
    expect((refused as unknown as { workspace?: unknown }).workspace).toBe(unsigned)

    install()
    recover.mockRejectedValueOnce('not-an-error')
    recover.mockRejectedValueOnce(null)
    recover.mockRejectedValueOnce(new WERR_INVALID_PARAMETER('firstAction', 'other'))
    await expect(refused.plan(args())).rejects.toBe('not-an-error')
    await expect(refused.plan(args())).rejects.toBeNull()
    await expect(refused.plan(args())).rejects.toMatchObject({ parameter: 'firstAction' })
    expect((refused as unknown as { workspace?: unknown }).workspace).toBeDefined()
  })

  test('settles a referenced workspace before an admin or hooked child leaves the batch', async () => {
    const admin = controller()
    const commit = jest.fn().mockResolvedValue(undefined)
    const signed = {
      references: () => true,
      planned: new Map(),
      actions: [{ txid: 'parent' }],
      commit,
      abort: jest.fn()
    }
    ;(admin as unknown as { workspace: typeof signed }).workspace = signed
    await expect(admin.plan(args({ isAdminOriginator: true }))).resolves.toBeUndefined()
    expect(commit).toHaveBeenCalledWith([], false)
    expect((admin as unknown as { workspace?: unknown }).workspace).toBeUndefined()

    const unrelated = controller()
    const untouched = {
      references: () => false,
      planned: new Map(),
      actions: [{ txid: 'parent' }],
      commit: jest.fn(),
      abort: jest.fn()
    }
    ;(unrelated as unknown as { workspace: typeof untouched }).workspace = untouched
    await expect(unrelated.plan(args({ isAdminOriginator: true }))).resolves.toBeUndefined()
    expect(untouched.commit).not.toHaveBeenCalled()
    expect(untouched.abort).not.toHaveBeenCalled()
    expect((unrelated as unknown as { workspace?: unknown }).workspace).toBe(untouched)

    const hooked = controller({ hook: async () => undefined })
    const hookedCommit = jest.fn().mockResolvedValue(undefined)
    ;(hooked as unknown as { workspace: object }).workspace = {
      references: () => true,
      planned: new Map(),
      actions: [{ txid: 'parent' }],
      commit: hookedCommit,
      abort: jest.fn()
    }
    await expect(hooked.plan(args({ inputs: [{}] }))).resolves.toBeUndefined()
    expect(hookedCommit).toHaveBeenCalledWith([], false)

    const pending = controller()
    const open = {
      references: () => true,
      planned: new Map([['unsigned', {}]]),
      actions: [{ txid: 'parent' }],
      commit: jest.fn(),
      abort: jest.fn()
    }
    ;(pending as unknown as { workspace: typeof open }).workspace = open
    await expect(pending.plan(args({ isAdminOriginator: true }))).rejects.toThrow('sign or abort pending actions first')
    expect(open.abort).not.toHaveBeenCalled()
    expect(open.commit).not.toHaveBeenCalled()
    expect((pending as unknown as { workspace?: unknown }).workspace).toBe(open)
  })

  test('settling resumes a soft-expired workspace and retires a terminal one', async () => {
    const expired = controller()
    const resume = jest.fn().mockResolvedValue(undefined)
    const resumable = {
      references: () => true,
      planned: new Map(),
      actions: [{ txid: 'parent' }],
      canResume: true,
      resume,
      commit: jest
        .fn()
        .mockRejectedValueOnce({ name: 'WERR_ACTION_BATCH_STATE', state: 'expired' })
        .mockResolvedValueOnce(undefined),
      abort: jest.fn()
    }
    ;(expired as unknown as { workspace: typeof resumable }).workspace = resumable
    await expect(expired.plan(args({ isAdminOriginator: true }))).resolves.toBeUndefined()
    expect(resume).toHaveBeenCalledTimes(1)
    expect(resumable.commit).toHaveBeenCalledTimes(2)
    expect((expired as unknown as { workspace?: unknown }).workspace).toBeUndefined()

    const terminal = controller()
    const aborted = {
      references: () => true,
      planned: new Map(),
      actions: [{ txid: 'parent' }],
      canResume: true,
      resume: jest.fn(),
      commit: jest.fn().mockRejectedValue({ name: 'WERR_ACTION_BATCH_STATE', state: 'aborted' }),
      abort: jest.fn().mockResolvedValue(undefined)
    }
    ;(terminal as unknown as { workspace: typeof aborted }).workspace = aborted
    await expect(terminal.plan(args({ isAdminOriginator: true }))).rejects.toMatchObject({ state: 'aborted' })
    expect(aborted.resume).not.toHaveBeenCalled()
    expect((terminal as unknown as { workspace?: unknown }).workspace).toBeUndefined()
  })

  test('a first action that cannot be reserved keeps the legacy path and retires a failed plan', async () => {
    const reserved = controller()
    jest
      .spyOn(reserved as unknown as { begin: () => Promise<unknown> }, 'begin')
      .mockRejectedValueOnce(new WERR_INVALID_PARAMETER('resolvedInputHook', 'legacy'))
      .mockRejectedValueOnce(new Error('storage down'))
      .mockResolvedValueOnce(undefined)
    await expect(reserved.plan(args())).resolves.toBeUndefined()
    await expect(reserved.plan(args())).rejects.toThrow('storage down')
    await expect(reserved.plan(args({ isNoSend: false }))).resolves.toBeUndefined()
    await expect(reserved.plan(args())).resolves.toBeUndefined()

    const failed = controller()
    const retire = jest.spyOn(failed as unknown as { retire: () => Promise<void> }, 'retire').mockResolvedValue()
    const capacity = { plan: jest.fn().mockRejectedValue(new WERR_INVALID_PARAMETER('firstAction', 'fit')) }
    const broken = { plan: jest.fn().mockRejectedValue(new Error('plan failed')) }
    jest
      .spyOn(failed as unknown as { begin: () => Promise<unknown> }, 'begin')
      .mockResolvedValueOnce(capacity)
      .mockResolvedValueOnce(broken)
    await expect(failed.plan(args())).resolves.toBeUndefined()
    await expect(failed.plan(args())).rejects.toThrow('plan failed')
    expect(retire).toHaveBeenCalledTimes(2)
    expect(capacity.plan).toHaveBeenCalledTimes(1)
    expect(broken.plan).toHaveBeenCalledTimes(1)
  })
})

test('a joined plan declares BEEF-only inputs so a remote hook can refuse them', async () => {
  const source = new Transaction()
  source.addOutput({ satoshis: 1000, lockingScript: Script.fromHex('7551') })
  const beef = new Beef()
  beef.mergeTransaction(source)
  const extendActionBatch = jest.fn(async () => {
    throw new WERR_INVALID_PARAMETER('resolvedInputHook', 'legacy')
  })
  const wallet = { storage: { extendActionBatch } } as unknown as Wallet
  const workspace = new ActionBatchWorkspace(
    wallet,
    {
      batchId: 'beef-hook',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      hardExpiresAt: new Date(Date.now() + 120_000).toISOString(),
      changeBasket: { name: 'default' },
      reservedOutputs: [],
      explicitOutputs: [],
      availableChangeCount: 0
    } as never,
    { inputBEEF: undefined } as ValidCreateActionArgs,
    {
      version: 1,
      maxInlineBytes: 1000,
      maxBlobBytes: 1000,
      maxConcurrentUploads: 1,
      leaseMs: 60_000,
      hardLifetimeMs: 120_000
    }
  )
  const outpoint = { txid: source.id('hex'), vout: 0 }
  await expect(
    workspace.plan({
      inputs: [{ outpoint, unlockingScriptLength: 1, inputDescription: 'external beef input' }],
      inputBEEF: beef.toBinary(),
      options: { noSendChange: [], sendWith: [], knownTxids: [] },
      isSignAction: false
    } as ValidCreateActionArgs)
  ).rejects.toMatchObject({ parameter: 'resolvedInputHook' })
  expect(extendActionBatch).toHaveBeenCalledWith(
    expect.objectContaining({
      batchId: 'beef-hook',
      targetSatoshis: 0,
      requestedOutputs: 0,
      explicitOutpoints: [outpoint]
    })
  )
})
