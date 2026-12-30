import { Hash, Utils, Random } from '@bsv/sdk/primitives'
import { LockingScript, PushDrop } from '@bsv/sdk/script'
import { Beef, Transaction } from '@bsv/sdk/transaction'
import {
  WalletClient,
  completeBoundAction,
  type BoundActionOptions,
  type CreateActionOutput,
  type WalletInterface
} from '@bsv/sdk/wallet'
import {
  check,
  choices,
  compare,
  decodeCode,
  encodeCode,
  readRegistration,
  registrationScript,
  requireScope,
  type EpicCertificationGate,
  type EpicMap,
  type EpicPayload,
  type EpicScheme,
  type Registration
} from '../core/index.js'
import { eachInOrder } from '../core/sequence.js'
import { ProfileRegistry, isAddressed, profileId } from '../profiles/index.js'
import { EpicBasket, EPIC_APP_BASKET, EPIC_WALLET_BASKET } from './basket.js'
import { EpicActivityJournal, type EpicActivity } from './journal.js'
import {
  bindIssuance,
  claimDraft,
  draftId,
  draftWallet,
  latestDraftEvent,
  refusedDraft
} from './issuance-draft.js'
import type { EpicEventStore } from './storage.js'

export interface EpicChainBinding {
  /** Display-order genesis hash, and a locally authenticated unique branch identifier. */
  genesis: string
  branch: string
}

export interface EpicWalletOptions {
  wallet?: WalletInterface
  store: EpicEventStore
  chain: EpicChainBinding
  /** Set only inside a wallet host with real administrative wallet permissions. */
  walletHost?: boolean
  basket?: string
  originator?: string
  certification?: EpicCertificationGate
  /** Returns one unique candidate following §3 discovery and conflict checks. */
  resolve(code: string): Promise<Transaction>
  /** Check cached intrinsic inclusion against the current independent header view and branch.
   * Return false after a reorganization or when a required proof is absent. */
  verifyCachedIntrinsic?: (tx: Transaction) => Promise<boolean>
  /** Verify ancestry, known conflicts, spendability, required asset evidence and current network. */
  verify(tx: Transaction, profile: string, purpose: 'use' | 'remember' | 'issue'): Promise<void>
  /** Publish exact BEEF in dependency order, to tm_epic and all asset topics; acknowledge exact txid. */
  publish(tx: Transaction, profile: string): Promise<{ txid: string }>
  /** Independently reconcile a previously released issuance and exact required admissions, without broadcasting. */
  published?: (tx: Transaction, profile: string) => Promise<boolean>
  /** Optional validation for profiles specified by a later BRC. */
  profiles?: ProfileRegistry
}

export interface EpicSourceInput {
  tx: Transaction
  vout: number
  unlockingScriptLength: number
  sign: NonNullable<BoundActionOptions['inputSigners']>[string]
}

export interface EpicIssuance {
  payload: EpicPayload
  suffix: Uint8Array
  inputs: EpicSourceInput[]
  /** Additional issuer outputs, in fixed order directly after the marker. */
  outputs?: CreateActionOutput[]
  scheme?: EpicScheme
}

export interface EpicResolved {
  code: string
  tx: Transaction
  registration: Registration
  option: EpicMap
  profile: string
  scheme: EpicScheme
}

export interface EpicWalletProfile<T> {
  readonly profile: string
  readonly mode: string
  perform(client: EpicWalletClient, resolved: EpicResolved): Promise<T>
}

const ANCHOR_PROTOCOL: [2, string] = [2, 'epic issuance anchor']
export function newEpicAttempt(): string {
  return Utils.toHex(Random(32))
}
export function actionLabel(attempt: string): string {
  check(/^[0-9a-f]{64}$/.test(attempt), 'invalid EPIC attempt')
  return 'epic ' + attempt
}

/** All feature modes exercised by this option must be present in the host grant. */
export function walletModes(option: EpicMap): string[] {
  const id = option.profile
  if (isAddressed(id)) {
    const isPublic = option.public === true
    const facilitated = isPublic
      ? typeof option.terms === 'object' && option.terms !== null && 'facilitator' in option.terms
      : Array.isArray(option.boxes) && option.boxes.length === 3
    return [facilitated ? 'facilitated' : 'direct', isPublic ? 'public' : 'sealed']
  }
  if (
    id === profileId('auction') ||
    id === profileId('fixed-key-invoice') ||
    id === profileId('legacy-address')
  )
    return ['onchain']
  if (id === profileId('crowdfund')) return ['onchain', String(option.mode ?? 'basic')]
  return [Object.hasOwn(option, 'facilitator') ? 'facilitated' : 'direct']
}

/** BRC-100 client plus local durable history. No network or facilitator URL is implied. */
export class EpicWalletClient {
  private constructor(
    readonly wallet: WalletInterface,
    readonly journal: EpicActivityJournal,
    readonly basket: EpicBasket,
    readonly identityKey: string,
    private readonly options: EpicWalletOptions
  ) {}

  static async connect(opts: EpicWalletOptions): Promise<EpicWalletClient> {
    const wallet = opts.wallet ?? new WalletClient()
    const basket = opts.basket ?? (opts.walletHost === true ? EPIC_WALLET_BASKET : EPIC_APP_BASKET)
    check(
      /^[a-z0-9]+(?: [a-z0-9]+)*$/.test(basket) &&
        basket.length >= 5 &&
        basket.length <= 300 &&
        basket !== 'default' &&
        !basket.startsWith('p ') &&
        (opts.walletHost === true || !basket.startsWith('admin')),
      'invalid EPIC basket'
    )
    check(
      /^[a-f0-9]{64}$/.test(opts.chain.genesis) && opts.chain.branch.length > 0,
      'invalid chain binding'
    )
    const { publicKey } = await wallet.getPublicKey({ identityKey: true }, opts.originator)
    check(/^0[23][0-9a-f]{64}$/.test(publicKey), 'invalid wallet identity')
    const chainKey = Utils.toHex(
      Hash.sha256(JSON.stringify([opts.chain.genesis, opts.chain.branch]))
    )
    const context = Utils.toHex(
      Hash.sha256(JSON.stringify([publicKey, opts.originator ?? '', basket, chainKey]))
    )
    return new EpicWalletClient(
      wallet,
      new EpicActivityJournal(opts.store, wallet, context, opts.originator),
      new EpicBasket(wallet, basket, chainKey, opts.originator),
      publicKey,
      { ...opts, chain: { ...opts.chain } }
    )
  }

  get originator(): string | undefined {
    return this.options.originator
  }
  get chain(): EpicChainBinding {
    return { ...this.options.chain }
  }
  history(code: string): AsyncGenerator<EpicActivity> {
    const { digest, scheme } = decodeCode(code)
    return this.journal.history(encodeCode(digest, scheme))
  }

  private validate(tx: Transaction, registration: Registration): void {
    ;(this.options.profiles ?? new ProfileRegistry()).validate(tx, registration)
  }

  async resolve(
    input: string | Uint8Array,
    selected?: string,
    mode = 'direct',
    role = 'payer'
  ): Promise<EpicResolved> {
    const { scheme, digest } = decodeCode(input)
    if (scheme === 'epic') {
      check(selected !== undefined, 'select an EPIC profile before production lookup')
      await requireScope(this.options.certification, scheme, selected, role, mode)
    }
    const code = encodeCode(digest, scheme)
    let tx: Transaction | undefined
    if (this.options.verifyCachedIntrinsic) {
      const [stored] = await this.journal.page('intrinsic:' + code, 0, 1)
      if (stored?.detail.beef instanceof Uint8Array) {
        const candidate = Transaction.fromAtomicBEEF(stored.detail.beef)
        const local = readRegistration(candidate)
        if (
          compare(local.digest, digest) === 0 &&
          (this.options.profiles ?? new ProfileRegistry()).validate(candidate, local).intrinsic &&
          (await this.options.verifyCachedIntrinsic(candidate))
        )
          tx = candidate
      }
    }
    tx ??= await this.options.resolve(code)
    const registration = readRegistration(tx)
    check(compare(registration.digest, digest) === 0, 'incorrect resolved code')
    const alternatives = choices(registration.payload.p)
    const requested = selected ?? (alternatives.length === 1 ? alternatives[0].profile : undefined)
    check(typeof requested === 'string', 'select an offered EPIC profile')
    const option = alternatives.find(o => o.profile === requested)
    check(option && typeof option.profile === 'string', 'select an offered EPIC profile')
    const profile = option.profile
    await requireScope(this.options.certification, scheme, profile, role, mode)
    await this.scopes(scheme, profile, role, walletModes(option))
    this.validate(tx, registration)
    await this.options.verify(tx, profile, 'use')
    return { code, tx, registration, scheme, profile, option }
  }

  async use<T>(input: string | Uint8Array, handler: EpicWalletProfile<T>): Promise<T> {
    const resolved = await this.resolve(input, handler.profile, handler.mode)
    return await handler.perform(this, resolved)
  }

  async remember(input: string | Uint8Array, profile?: string, mode = 'direct'): Promise<string> {
    const r = await this.resolve(input, profile, mode)
    await this.options.verify(r.tx, r.profile, 'remember')
    if (
      this.options.verifyCachedIntrinsic &&
      (this.options.profiles ?? new ProfileRegistry()).validate(r.tx, r.registration).intrinsic &&
      (await this.options.verifyCachedIntrinsic(r.tx))
    ) {
      const stream = 'intrinsic:' + r.code,
        [stored] = await this.journal.page(stream, 0, 1)
      if (!stored)
        await this.journal.append(stream, 0, {
          kind: 'resolved',
          time: Date.now(),
          txid: r.tx.id('hex'),
          detail: { beef: Uint8Array.from(r.tx.toAtomicBEEF()) }
        })
    }
    const ref = await this.basket.save(
      {
        code: r.code,
        issuerTxid: r.tx.id('hex'),
        profile: r.profile
      },
      true
    )
    return ref
  }

  /** A controlled, separately funded input fixes c before the final registration is encoded. */
  async createAnchor(attempt: string): Promise<EpicSourceInput> {
    actionLabel(attempt)
    const template = new PushDrop(this.wallet, this.originator)
    const lock = await template.lock([], ANCHOR_PROTOCOL, attempt, 'self', true, false)
    const stream = 'anchor:' + attempt
    const previous = await latestDraftEvent(this.journal, stream, attempt)
    if (previous?.kind === 'signed' && previous.detail.beef instanceof Uint8Array)
      return this.anchorFrom(Transaction.fromAtomicBEEF(previous.detail.beef), attempt)
    if (previous && !refusedDraft(previous))
      throw new Error('Original anchor attempt requires wallet action reconciliation')
    const outputs = [
      { lockingScript: lock.toHex(), satoshis: 1, outputDescription: 'EPIC issuance anchor' }
    ]
    const claim = await claimDraft(
      this.journal,
      stream,
      attempt,
      draftId(stream, outputs),
      previous,
      {}
    )
    const tx = await completeBoundAction(
      draftWallet(this.wallet, this.journal, stream, claim),
      {
        description: 'Fund EPIC issuance anchor',
        labels: [actionLabel(attempt)],
        outputs,
        options: { randomizeOutputs: false, acceptDelayedBroadcast: false }
      },
      {},
      this.originator
    )
    await this.journal.transition(stream, attempt, ['signing'], {
      kind: 'signed',
      time: Date.now(),
      txid: tx.id('hex'),
      detail: { beef: Uint8Array.from(tx.toAtomicBEEF()) }
    })
    return this.anchorFrom(tx, attempt)
  }

  async recoverAnchor(tx: Transaction, attempt: string): Promise<EpicSourceInput> {
    const anchor = await this.anchorFrom(tx, attempt)
    await this.journal.transition('anchor:' + attempt, attempt, ['signing'], {
      kind: 'signed',
      time: Date.now(),
      txid: tx.id('hex'),
      detail: { beef: Uint8Array.from(tx.toAtomicBEEF()) }
    })
    return anchor
  }

  guardedWallet(authorize: () => Promise<void>): WalletInterface {
    return new Proxy(this.wallet, {
      get(target, key) {
        const member = Reflect.get(target, key, target)
        if (typeof member !== 'function') return member
        if (key === 'createAction' || key === 'signAction' || key === 'createSignature')
          return async (...args: unknown[]) => {
            await authorize()
            return Reflect.apply(member, target, args)
          }
        return member.bind(target)
      }
    })
  }

  async scope(scheme: EpicScheme, profile: string, role: string, mode: string): Promise<void> {
    await requireScope(this.options.certification, scheme, profile, role, mode)
  }

  scopes(
    scheme: EpicScheme,
    profile: string,
    role: string,
    modes: readonly string[]
  ): Promise<void> {
    return eachInOrder(modes, mode => this.scope(scheme, profile, role, mode))
  }

  private issuerScopes(scheme: EpicScheme, options: EpicMap[]): Promise<void> {
    return eachInOrder(options, option =>
      this.scopes(scheme, String(option.profile), 'issuer', walletModes(option))
    )
  }

  async publishSpend(tx: Transaction, profile: string): Promise<void> {
    const evidence = await this.options.publish(tx, profile)
    check(evidence.txid === tx.id('hex'), 'processor did not acknowledge exact settlement')
  }

  async anchorFrom(tx: Transaction, attempt: string): Promise<EpicSourceInput> {
    actionLabel(attempt)
    const template = new PushDrop(this.wallet, this.originator)
    const lock = await template.lock([], ANCHOR_PROTOCOL, attempt, 'self', true, false)
    check(
      tx.outputs[0]?.satoshis === 1 && tx.outputs[0].lockingScript.toHex() === lock.toHex(),
      'incorrect anchor'
    )
    const unlocker = template.unlock(ANCHOR_PROTOCOL, attempt, 'self', 'all', false, 1, lock)
    return { tx, vout: 0, unlockingScriptLength: 74, sign: (spend, i) => unlocker.sign(spend, i) }
  }

  async issue(
    plan: EpicIssuance,
    attempt = newEpicAttempt()
  ): Promise<{ code: string; tx: Transaction }> {
    actionLabel(attempt)
    const scheme = plan.scheme ?? 'epic-unsafe'
    const script = registrationScript(plan.payload, plan.suffix)
    const outputs: CreateActionOutput[] = [
      { satoshis: 1, lockingScript: Utils.toHex(script), outputDescription: 'EPIC registration' },
      ...(plan.outputs ?? []).map(o => (o.tags ? { ...o, tags: [...o.tags] } : { ...o }))
    ]
    const draft = new Transaction(1, [], [], 0)
    const sources = new Beef()
    const signers: NonNullable<BoundActionOptions['inputSigners']> = {}
    const inputs = plan.inputs.map(i => {
      check(i.tx.outputs[i.vout] !== undefined, 'invalid issuance source')
      sources.mergeTransaction(i.tx)
      const point = i.tx.id('hex') + '.' + i.vout
      check(!(point in signers), 'duplicate issuance source')
      signers[point] = async (tx, index) => {
        await authorize()
        return i.sign(tx, index)
      }
      draft.addInput({ sourceTransaction: i.tx, sourceOutputIndex: i.vout })
      return {
        outpoint: point,
        inputDescription: 'EPIC issuance input',
        unlockingScriptLength: i.unlockingScriptLength
      }
    })
    for (const o of outputs)
      draft.addOutput({
        satoshis: o.satoshis,
        lockingScript: LockingScript.fromHex(o.lockingScript)
      })
    const registration = readRegistration(draft)
    const code = encodeCode(registration.digest, scheme)
    const options = choices(registration.payload.p)
    const authorize = () => this.issuerScopes(scheme, options)
    await authorize()
    this.validate(draft, registration)
    const profile = options[0].profile as string
    const request = draftId(code, outputs, inputs)
    const [initial] = await this.journal.page(code, 0, 1)
    const previous = initial && (await latestDraftEvent(this.journal, code, attempt))
    check(
      !initial ||
        (initial.kind === 'signing' &&
          initial.detail.operation === 'issue' &&
          initial.attempt === attempt &&
          refusedDraft(previous)),
      'existing EPIC issuance: recover its original attempt'
    )
    if (initial) check(initial.detail.request === request, 'changed issuance request')
    await bindIssuance(this.journal, attempt, request)
    const claim = await claimDraft(this.journal, code, attempt, request, previous, {
      profile,
      operation: 'issue',
      outputs: outputs.map(o => [o.satoshis, o.lockingScript]),
      inputs: inputs.map(i => i.outpoint)
    })
    const tx = await completeBoundAction(
      draftWallet(this.wallet, this.journal, code, claim, authorize),
      {
        version: 1,
        lockTime: 0,
        description: 'Issue EPIC registration',
        labels: [actionLabel(attempt)],
        inputBEEF: sources.toBinary(),
        inputs,
        outputs,
        options: { noSend: true, randomizeOutputs: false }
      },
      { inputSigners: signers },
      this.originator
    )
    await this.recordIssued(code, attempt, tx)
    return { code, tx }
  }

  /** Return just the issuance lifecycle, independent of concurrent payments on the same code. */
  async issuanceHistory(code: string): Promise<EpicActivity[]> {
    const events: EpicActivity[] = []
    for await (const e of this.history(code)) {
      const initial = e.detail.operation === 'issue' && e.kind === 'signing'
      if (
        initial ||
        (events[0]?.attempt &&
          events[0].attempt === e.attempt &&
          (e.kind === 'signed' || e.kind === 'submitted'))
      )
        events.push(e)
      if (events.length === 3) break
    }
    return events
  }

  /** After a lost wallet result recover the original action by its label, and supply its signed BEEF. */
  async recordIssued(code: string, attempt: string, tx: Transaction): Promise<void> {
    const { digest, scheme } = decodeCode(code)
    code = encodeCode(digest, scheme)
    const r = readRegistration(tx)
    check(compare(digest, r.digest) === 0, 'issuance recovery digest mismatch')
    const [initial, recorded] = await this.issuanceHistory(code)
    check(
      initial?.kind === 'signing' &&
        initial.attempt === attempt &&
        initial.detail.operation === 'issue',
      'unknown issuance attempt'
    )
    check(
      Array.isArray(initial.detail.outputs) &&
        initial.detail.outputs.every(
          (o, i) =>
            Array.isArray(o) &&
            typeof o[0] === 'number' &&
            o[0] === tx.outputs[i]?.satoshis &&
            o[1] === tx.outputs[i].lockingScript.toHex()
        ),
      'recovered issuance outputs mismatch'
    )
    check(
      Array.isArray(initial.detail.inputs) &&
        initial.detail.inputs.every(o =>
          tx.inputs.some(
            i => (i.sourceTXID ?? i.sourceTransaction?.id('hex')) + '.' + i.sourceOutputIndex === o
          )
        ) &&
        tx.inputs.every(i => i.unlockingScript !== undefined),
      'recovered issuance inputs mismatch'
    )
    const profile = initial.detail.profile as string
    this.validate(tx, r)
    if (recorded) {
      check(
        recorded.kind === 'signed' && recorded.txid === tx.id('hex'),
        'competing signed issuance'
      )
      return
    }
    await this.journal.transition(code, attempt, ['signing'], {
      kind: 'signed',
      time: Date.now(),
      txid: tx.id('hex'),
      detail: { profile, beef: Uint8Array.from(tx.toAtomicBEEF()) }
    })
  }

  /** Idempotent publication from the exact durable signed artifact. */
  async publishIssued(code: string, reconcileOnly = false): Promise<string> {
    const { digest, scheme } = decodeCode(code)
    code = encodeCode(digest, scheme)
    const [started, signed, published] = await this.issuanceHistory(code)
    check(
      started?.detail.operation === 'issue' &&
        signed?.kind === 'signed' &&
        signed.txid &&
        signed.detail.beef instanceof Uint8Array,
      'no recoverable signed issuance'
    )
    const profile = signed.detail.profile as string
    const tx = Transaction.fromAtomicBEEF(signed.detail.beef)
    const r = readRegistration(tx)
    check(
      tx.id('hex') === signed.txid && compare(r.digest, digest) === 0,
      'stored issuance mismatch'
    )
    if (!published) {
      if (reconcileOnly) {
        check(
          await this.options.published?.(tx, profile),
          'issued transaction requires independent publication evidence'
        )
      } else {
        await this.options.verify(tx, profile, 'issue')
        await this.issuerScopes(scheme, choices(r.payload.p))
        const evidence = await this.options.publish(tx, profile)
        check(evidence.txid === signed.txid, 'publication did not acknowledge the issued TXID')
      }
      await this.recordPublication(code, started.attempt!, signed.txid, profile)
    } else
      check(
        published.kind === 'submitted' && published.txid === signed.txid,
        'invalid publication journal'
      )
    if (!reconcileOnly) {
      await this.issuerScopes(scheme, choices(r.payload.p))
      const saved = await this.basket.find(code)
      check(!saved || saved.issuerTxid === signed.txid, 'conflicting saved EPIC issuance')
      if (!saved) await this.basket.save({ code, issuerTxid: signed.txid, profile })
    }
    return signed.txid
  }

  private async recordPublication(
    code: string,
    attempt: string,
    txid: string,
    profile: string
  ): Promise<void> {
    try {
      await this.journal.transition(code, attempt, ['signed'], {
        kind: 'submitted',
        time: Date.now(),
        txid,
        detail: { profile }
      })
    } catch (error) {
      const [, , other] = await this.issuanceHistory(code)
      if (other?.kind !== 'submitted' || other.txid !== txid) throw error
    }
  }

  async actions(attempt: string, offset = 0, limit = 100) {
    return await this.wallet.listActions(
      {
        labels: [actionLabel(attempt)],
        includeInputs: true,
        includeOutputs: true,
        includeLabels: true,
        offset,
        limit
      },
      this.originator
    )
  }
}
