import { Hash, Utils } from '@bsv/sdk/primitives'
import type { CreateActionOutput, WalletInterface } from '@bsv/sdk/wallet'
import { check, type EpicMap } from '../core/index.js'
import type { EpicActivity, EpicActivityJournal } from './journal.js'

const SHORTFALL = 'WERR_INSUFFICIENT_FUNDS'

// Bind the requested outputs and routing. Source proofs and translated descriptions can change.
export function draftId(
  stream: string,
  outputs: CreateActionOutput[],
  inputs: { outpoint: string; unlockingScriptLength: number }[] = []
): string {
  return Utils.toHex(
    Hash.sha256(
      JSON.stringify([
        stream,
        inputs.map(i => [i.outpoint, i.unlockingScriptLength]),
        outputs.map(o => [o.satoshis, o.lockingScript, o.basket, o.tags, o.customInstructions])
      ])
    )
  )
}

export function refusedDraft(event: EpicActivity | undefined): boolean {
  return (
    event?.kind === 'declined' &&
    event.detail.operation === 'unsigned-draft' &&
    event.detail.reason === SHORTFALL
  )
}

/** Read the current claim, never an earlier refusal superseded by a retry. */
export async function latestDraftEvent(
  journal: EpicActivityJournal,
  stream: string,
  attempt: string
) {
  let latest: EpicActivity | undefined
  for await (const event of journal.history(stream)) {
    if (event.attempt === attempt) latest = event
  }
  return latest
}

// One attempt must never cross code streams, even when a changed payload derives a new code.
export async function bindIssuance(journal: EpicActivityJournal, attempt: string, request: string) {
  const stream = 'issuance:' + attempt
  const [first] = await journal.page(stream, 0, 1)
  if (first) {
    check(first.attempt === attempt && first.detail.request === request, 'changed issuance request')
    return
  }
  await journal.append(stream, 0, {
    kind: 'created',
    time: Date.now(),
    attempt,
    detail: { request }
  })
}

export async function claimDraft(
  journal: EpicActivityJournal,
  stream: string,
  attempt: string,
  request: string,
  previous: EpicActivity | undefined,
  detail: EpicMap
): Promise<EpicActivity> {
  if (!previous)
    return journal.append(stream, 0, {
      kind: 'signing',
      time: Date.now(),
      attempt,
      detail: { ...detail, request }
    })
  check(
    refusedDraft(previous) && previous.attempt === attempt && previous.detail.request === request,
    'original EPIC attempt requires reconciliation'
  )
  return journal.transition(
    stream,
    attempt,
    ['declined'],
    {
      kind: 'signing',
      time: Date.now(),
      detail: { operation: 'retry-draft', request }
    },
    previous.revision
  )
}

function refusal(error: unknown): EpicMap | undefined {
  if (!error || typeof error !== 'object') return
  const e = error as Record<string, unknown>
  if (e.name !== SHORTFALL && e.code !== SHORTFALL) return
  if (
    ['tx', 'txid', 'reference', 'signableTransaction', 'sendWithResults', 'noSendChange'].some(
      k => k in e
    )
  )
    return
  const detail: EpicMap = { operation: 'unsigned-draft', reason: SHORTFALL }
  for (const key of ['moreSatoshisNeeded', 'totalSatoshisNeeded']) {
    const value = e[key]
    if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) detail[key] = value
  }
  return detail
}

/** Catch only the explicit draft call. Authorization, validation and all signing failures stay closed. */
export function draftWallet(
  wallet: WalletInterface,
  journal: EpicActivityJournal,
  stream: string,
  claim: EpicActivity,
  authorize?: () => Promise<void>
): Pick<WalletInterface, 'createAction' | 'signAction' | 'abortAction'> {
  let signing = false
  return {
    async createAction(args, originator) {
      await authorize?.()
      check(args.options?.signAndProcess === false, 'unsigned EPIC draft required')
      try {
        return await wallet.createAction(args, originator)
      } catch (error) {
        const detail = refusal(error)
        if (detail) {
          await journal.transition(
            stream,
            claim.attempt!,
            ['signing'],
            {
              kind: 'declined',
              time: Date.now(),
              detail: { ...detail, request: claim.detail.request }
            },
            claim.revision
          )
        }
        throw error
      }
    },
    async signAction(args, originator) {
      await authorize?.()
      signing = true
      return wallet.signAction(args, originator)
    },
    // Even older SDK peers may request cleanup after a lost signing reply.
    // Keep the original action recoverable until it has been reconciled.
    abortAction(args, originator) {
      return signing ? Promise.resolve({ aborted: false }) : wallet.abortAction(args, originator)
    }
  }
}
