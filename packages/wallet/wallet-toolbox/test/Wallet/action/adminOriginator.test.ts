import { Beef } from '@bsv/sdk'
import * as generateChange from '../../../src/storage/methods/generateChange'
import type { GenerateChangeSdkParams } from '../../../src/storage/methods/generateChange'
import { _tu, TestWalletNoSetup } from '../../utils/TestUtilsWalletStorage'
import type { AdminValidCreateActionArgs } from '../../../src/utility/adminOriginator'

const ADMIN = 'admin.wallet.example'
const APP = 'app.example'
const LOCK = '76a914111111111111111111111111111111111111111188ac'
const ANYONE_CAN_SPEND = '7551'

let stagedParentBasket = 0

async function spendStagedParent(
  ctx: TestWalletNoSetup,
  childOriginator: string
): Promise<{
  parent: { txid: string; basket: string }
  child: { txid: string }
  output: { spendable: boolean; spentBy?: number | null }
}> {
  const basket = `chain-parent-${stagedParentBasket++}`
  const parent = await ctx.wallet.createAction(
    {
      description: 'stage a parent output',
      outputs: [
        {
          satoshis: 10000,
          lockingScript: ANYONE_CAN_SPEND,
          outputDescription: 'parent',
          basket
        }
      ],
      options: { noSend: true, randomizeOutputs: false }
    },
    APP
  )
  const child = await ctx.wallet.createAction(
    {
      description: 'spend the staged parent output',
      inputBEEF: parent.tx,
      inputs: [
        {
          outpoint: `${parent.txid!}.0`,
          unlockingScript: '00',
          inputDescription: 'spend parent'
        }
      ],
      outputs: [{ satoshis: 1000, lockingScript: ANYONE_CAN_SPEND, outputDescription: 'child' }],
      options: { noSend: true, randomizeOutputs: false }
    },
    childOriginator
  )
  await ctx.wallet.createAction({
    description: 'send the parent and child',
    options: { sendWith: [parent.txid!, child.txid!] }
  })
  const [output] = await ctx.activeStorage.findOutputs({
    partial: { userId: ctx.userId, txid: parent.txid, vout: 0 }
  })
  return {
    parent: { txid: parent.txid!, basket },
    child: { txid: child.txid! },
    output
  }
}

function signableInputCount(tx: number[] | Uint8Array): number {
  const beef = Beef.fromBinary(tx)
  const atomicId = beef.atomicTxid
  const atomic = atomicId == null ? undefined : beef.findTxid(atomicId)?.tx
  if (atomic == null) throw new Error('signable transaction is missing its atomic transaction')
  return atomic.inputs.length
}

describe.each(['legacy', 'auto'] as const)('Wallet admin originator (%s)', mode => {
  jest.setTimeout(120000)
  let ctx: TestWalletNoSetup

  beforeAll(async () => {
    ctx = await _tu.createLegacyWalletSQLiteCopy(`adminOriginator-${mode}`, mode)
    ctx.wallet.setAdminOriginator(ADMIN)
  })

  afterAll(async () => {
    await ctx.storage.destroy()
  })

  afterEach(() => {
    jest.restoreAllMocks()
    ctx.activeStorage.validateResolvedActionInput = undefined
  })

  test('is set once, by trusted host code', () => {
    expect(ctx.wallet.adminOriginator).toBe(ADMIN)
    expect(() => ctx.wallet.setAdminOriginator('other.example')).toThrow('already set')
    expect(ctx.wallet.adminOriginator).toBe(ADMIN)
  })

  test('createAction tells storage whose action it is from the originator argument alone', async () => {
    const seen: Array<boolean | undefined> = []
    const realCreate = ctx.activeStorage.createAction.bind(ctx.activeStorage)
    jest.spyOn(ctx.activeStorage, 'createAction').mockImplementation(async (auth, vargs) => {
      seen.push((vargs as AdminValidCreateActionArgs).isAdminOriginator)
      return await realCreate(auth, vargs)
    })
    const realBegin = ctx.activeStorage.beginActionBatch.bind(ctx.activeStorage)
    jest.spyOn(ctx.activeStorage, 'beginActionBatch').mockImplementation(async (auth, args) => {
      seen.push((args.firstAction as AdminValidCreateActionArgs).isAdminOriginator)
      return await realBegin(auth, args)
    })
    const args = () => ({
      description: 'admin flag check',
      outputs: [{ satoshis: 1000, lockingScript: LOCK, outputDescription: 'payment' }],
      options: { noSend: true, randomizeOutputs: false }
    })
    await ctx.wallet.createAction(args(), ADMIN)
    await ctx.wallet.createAction(args(), APP)
    await ctx.wallet.createAction(args())
    // A caller cannot set the flag through action fields either.
    await ctx.wallet.createAction({ ...args(), isAdminOriginator: true } as never, APP)
    expect(seen).toEqual([true, false, false, false])
  })

  test('an admin action keeps a minimal funding plan; other actions keep the managed plan', async () => {
    const plans: GenerateChangeSdkParams[] = []
    const real = generateChange.generateChangeSdk
    jest.spyOn(generateChange, 'generateChangeSdk').mockImplementation(async (params, ...rest) => {
      plans.push(params)
      return await real(params, ...rest)
    })
    const create = (originator: string) =>
      ctx.wallet.createAction(
        {
          description: 'funding plan check',
          outputs: [{ satoshis: 1000, lockingScript: LOCK, outputDescription: 'payment' }],
          options: { noSend: true, randomizeOutputs: false }
        },
        originator
      )
    await create(ADMIN)
    await create(APP)
    const [admin, app] = [plans[0], plans.at(-1)!]
    expect(admin).toMatchObject({
      changeFirstSatoshis: 1,
      targetNetCount: undefined,
      surplusPoolShaping: false,
      maxMigrationInputs: 0
    })
    expect(app.changeFirstSatoshis).toBe(app.changeInitialSatoshis)
    expect(app.targetNetCount).toEqual(expect.any(Number))
    expect(app.surplusPoolShaping).toBe(true)
  })

  test('an admin exact input set does not gain funding inputs', async () => {
    const staged = await ctx.wallet.createAction(
      {
        description: 'stage an exact admin input',
        outputs: [{ satoshis: 5000, lockingScript: LOCK, outputDescription: 'exact', basket: 'admin exact' }],
        options: { noSend: true, randomizeOutputs: false }
      },
      ADMIN
    )
    const spent = await ctx.wallet.createAction(
      {
        description: 'spend the exact admin input',
        inputBEEF: staged.tx,
        inputs: [
          {
            outpoint: `${staged.txid!}.0`,
            inputDescription: 'exact',
            unlockingScriptLength: 107
          }
        ],
        outputs: [{ satoshis: 1000, lockingScript: LOCK, outputDescription: 'exact spend' }],
        options: { noSend: true, randomizeOutputs: false, signAndProcess: false }
      },
      ADMIN
    )
    expect(signableInputCount(spent.signableTransaction!.tx!)).toBe(1)
  })

  test('only the admin originator reads output customInstructions', async () => {
    // Knex and IndexedDB storage do not return customInstructions; a host
    // storage may. The Wallet redacts them for every originator but the admin.
    const stored = () => ({
      totalActions: 1,
      actions: [
        {
          txid: '00'.repeat(32),
          satoshis: 1000,
          status: 'completed',
          isOutgoing: true,
          description: 'stored action',
          version: 1,
          lockTime: 0,
          outputs: [
            {
              satoshis: 1000,
              spendable: true,
              tags: [],
              outputIndex: 0,
              outputDescription: 'with instructions',
              basket: 'admin ci',
              customInstructions: '{"secret":"metadata"}'
            }
          ]
        }
      ]
    })
    jest.spyOn(ctx.storage, 'listActions').mockImplementation(async () => stored() as never)
    const read = async (originator?: string) =>
      (await ctx.wallet.listActions({ labels: [], includeOutputs: true }, originator)).actions
        .flatMap(a => a.outputs ?? [])
        .map(o => o.customInstructions)
    expect(await read(ADMIN)).toEqual(['{"secret":"metadata"}'])
    expect(await read('Admin.Wallet.Example:443')).toEqual(['{"secret":"metadata"}'])
    await expect(read('HTTPS://Admin.Wallet.Example:443')).rejects.toThrow(/originator/)
    expect(await read(APP)).toEqual([undefined])
    expect(await read('admin.wallet.example.evil.com')).toEqual([undefined])
    expect(await read()).toEqual([undefined])
  })

  test('validateResolvedActionInput sees the resolved source output and can refuse a non-admin input', async () => {
    const first = await ctx.wallet.createAction(
      {
        description: 'stage a protected output',
        outputs: [{ satoshis: 2000, lockingScript: LOCK, outputDescription: 'protected', basket: 'admin state' }],
        options: { noSend: true, randomizeOutputs: false }
      },
      ADMIN
    )
    const outpoint = `${first.txid!}.0`
    const calls: Array<{ admin?: boolean; outputId?: number }> = []
    ctx.activeStorage.validateResolvedActionInput = async (vargs, input) => {
      calls.push({ admin: vargs.isAdminOriginator, outputId: input.output?.outputId })
      if (vargs.isAdminOriginator !== true && input.output != null) throw new Error('admin state input')
    }
    const spend = (originator: string) =>
      ctx.wallet.createAction(
        {
          description: 'spend the protected output',
          inputBEEF: first.tx,
          inputs: [{ outpoint, inputDescription: 'protected', unlockingScriptLength: 107 }],
          outputs: [{ satoshis: 500, lockingScript: LOCK, outputDescription: 'spend output' }],
          options: { noSend: true, randomizeOutputs: false, signAndProcess: false }
        },
        originator
      )
    await expect(spend(APP)).rejects.toThrow('admin state input')
    expect(calls).toHaveLength(1)
    expect(calls[0].admin).toBe(false)
    expect(calls[0].outputId).toBeGreaterThan(0)
    calls.length = 0
    await expect(spend('https://ADMIN.WALLET.EXAMPLE:8443')).rejects.toThrow(/originator/)
    const allowed = await spend('ADMIN.WALLET.EXAMPLE:8443')
    expect(signableInputCount(allowed.signableTransaction!.tx!)).toBeGreaterThan(0)
    expect(calls).toHaveLength(1)
    expect(calls[0].admin).toBe(true)
  })

  test('an admin child that spends a staged noSend output records spentBy', async () => {
    const { parent, child, output } = await spendStagedParent(ctx, ADMIN)
    expect(output.spendable).toBe(false)
    const [spending] = await ctx.activeStorage.findTransactions({
      partial: { transactionId: output.spentBy, userId: ctx.userId },
      noRawTx: true
    })
    expect(spending.txid).toBe(child.txid)
    const listed = await ctx.wallet.listOutputs({ basket: parent.basket, limit: 100 }, APP)
    expect(listed.outputs.some(item => item.outpoint === `${parent.txid}.0`)).toBe(false)
  })

  test('a hooked child that spends a staged noSend output records spentBy', async () => {
    const calls: Array<number | undefined> = []
    ctx.activeStorage.validateResolvedActionInput = async (_vargs, input) => {
      calls.push(input.output?.outputId)
    }
    const { parent, child, output } = await spendStagedParent(ctx, APP)
    expect(calls.some(outputId => outputId != null && outputId > 0)).toBe(true)
    expect(output.spendable).toBe(false)
    const [spending] = await ctx.activeStorage.findTransactions({
      partial: { transactionId: output.spentBy, userId: ctx.userId },
      noRawTx: true
    })
    expect(spending.txid).toBe(child.txid)
    const listed = await ctx.wallet.listOutputs({ basket: parent.basket, limit: 100 }, APP)
    expect(listed.outputs.some(item => item.outpoint === `${parent.txid}.0`)).toBe(false)
  })

  test('an unsigned plan is left in place when another child would leave the batch', async () => {
    const isolated = await _tu.createLegacyWalletSQLiteCopy(`adminOriginatorUnsigned-${mode}`, mode)
    isolated.wallet.setAdminOriginator(ADMIN)
    try {
      const parent = await isolated.wallet.createAction(
        {
          description: 'stage two parent outputs',
          outputs: [
            {
              satoshis: 5000,
              lockingScript: ANYONE_CAN_SPEND,
              outputDescription: 'parent zero',
              basket: 'unsigned a0'
            },
            { satoshis: 5000, lockingScript: ANYONE_CAN_SPEND, outputDescription: 'parent one', basket: 'unsigned a1' }
          ],
          options: { noSend: true, randomizeOutputs: false }
        },
        APP
      )
      const atomic = Beef.fromBinary(parent.tx!).findAtomicTransaction(parent.txid!)
      const customVouts = atomic!.outputs.flatMap((output, vout) =>
        output.lockingScript.toHex() === ANYONE_CAN_SPEND ? [vout] : []
      )
      const pending = await isolated.wallet.createAction(
        {
          description: 'unsigned child of the second parent output',
          inputBEEF: parent.tx,
          inputs: [
            {
              outpoint: `${parent.txid!}.${customVouts[1]}`,
              unlockingScript: '00',
              inputDescription: 'unsigned child'
            }
          ],
          outputs: [{ satoshis: 1000, lockingScript: ANYONE_CAN_SPEND, outputDescription: 'unsigned spend' }],
          options: { noSend: true, randomizeOutputs: false, signAndProcess: false }
        },
        APP
      )
      const reference = pending.signableTransaction!.reference
      if (mode === 'legacy') {
        await isolated.wallet.createAction(
          {
            description: 'admin spend of A.0 on the legacy path',
            inputBEEF: parent.tx,
            inputs: [
              {
                outpoint: `${parent.txid!}.${customVouts[0]}`,
                unlockingScript: '00',
                inputDescription: 'admin spend'
              }
            ],
            outputs: [{ satoshis: 1000, lockingScript: ANYONE_CAN_SPEND, outputDescription: 'admin spend' }],
            options: { noSend: true, randomizeOutputs: false }
          },
          ADMIN
        )
        expect(isolated.wallet.pendingSignActions[reference]).toBeDefined()
        return
      }
      await expect(
        isolated.wallet.createAction(
          {
            description: 'admin spend of the first parent output while D is unsigned',
            inputBEEF: parent.tx,
            inputs: [
              {
                outpoint: `${parent.txid!}.${customVouts[0]}`,
                unlockingScript: '00',
                inputDescription: 'admin spend'
              }
            ],
            outputs: [{ satoshis: 1000, lockingScript: ANYONE_CAN_SPEND, outputDescription: 'admin spend' }],
            options: { noSend: true, randomizeOutputs: false }
          },
          ADMIN
        )
      ).rejects.toThrow('sign or abort pending actions first')
      expect(isolated.wallet.actionBatch.hasWorkspace).toBe(true)
      expect(isolated.wallet.pendingSignActions[reference]).toBeDefined()
      await expect(isolated.wallet.signAction({ reference, spends: {} })).resolves.toEqual(
        expect.objectContaining({ txid: expect.any(String) })
      )
    } finally {
      await isolated.storage.destroy()
    }
  })
})

describe.each(['legacy', 'auto'] as const)('admin originator normalization (%s)', mode => {
  jest.setTimeout(120000)

  test('matches scheme, port and case, and fails closed for any other host', async () => {
    const ctx = await _tu.createLegacyWalletSQLiteCopy(`adminOriginatorNorm-${mode}`, mode)
    try {
      expect(() => ctx.wallet.setAdminOriginator('')).toThrow('non-empty')
      expect(() => ctx.wallet.setAdminOriginator('   ')).toThrow('non-empty')
      ctx.wallet.setAdminOriginator('https://Admin.Wallet.Example:8443')
      expect(ctx.wallet.adminOriginator).toBe(ADMIN)

      const seen: Array<boolean | undefined> = []
      const realCreate = ctx.activeStorage.createAction.bind(ctx.activeStorage)
      jest.spyOn(ctx.activeStorage, 'createAction').mockImplementation(async (auth, vargs) => {
        seen.push((vargs as AdminValidCreateActionArgs).isAdminOriginator)
        return await realCreate(auth, vargs)
      })
      const realBegin = ctx.activeStorage.beginActionBatch.bind(ctx.activeStorage)
      jest.spyOn(ctx.activeStorage, 'beginActionBatch').mockImplementation(async (auth, args) => {
        seen.push((args.firstAction as AdminValidCreateActionArgs).isAdminOriginator)
        return await realBegin(auth, args)
      })
      const args = () => ({
        description: 'originator normalization',
        outputs: [{ satoshis: 1000, lockingScript: LOCK, outputDescription: 'payment' }],
        options: { noSend: true, randomizeOutputs: false }
      })
      await ctx.wallet.createAction(args(), 'ADMIN.WALLET.EXAMPLE:443')
      await ctx.wallet.createAction(args(), 'admin.wallet.example')
      await ctx.wallet.createAction(args(), 'admin.wallet.example.evil.com')
      await ctx.wallet.createAction(args(), 'evil.example')
      await ctx.wallet.createAction(args())
      expect(seen).toEqual([true, true, false, false, false])
      await expect(ctx.wallet.createAction(args(), 'https://admin.wallet.example')).rejects.toThrow(/originator/)
      await expect(ctx.wallet.createAction(args(), 'https://app.example/path?x=1')).rejects.toThrow(/originator/)
      await expect(ctx.wallet.signAction({} as never, 'https://app.example/path?x=1')).rejects.toThrow(/originator/)
      await expect(ctx.wallet.abortAction({} as never, 'https://app.example/path?x=1')).rejects.toThrow(/originator/)
      await expect(ctx.wallet.listActions({ labels: [] }, 'https://app.example/path?x=1')).rejects.toThrow(/originator/)
      await expect(ctx.wallet.createAction(args(), 'not a host')).rejects.toThrow()
      expect(seen).toEqual([true, true, false, false, false])
      ;(ctx.wallet as unknown as { adminOriginatorValue?: string }).adminOriginatorValue = ''
      await ctx.wallet.listActions({ labels: [] }, ADMIN)
      expect(ctx.wallet.adminOriginator).toBe('')
    } finally {
      await ctx.storage.destroy()
    }
  })
})
