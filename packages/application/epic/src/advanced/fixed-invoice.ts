import { Transaction, type TransactionInput, type TransactionOutput } from '@bsv/sdk'
import { decodePayload } from '../core/index.js'
import { shortAuthenticator } from './authenticator.js'
import {
  URI,
  MAX_MONEY,
  bytes,
  decimal,
  fields,
  hash160,
  hash256,
  hex,
  input,
  join,
  key,
  le,
  markerPayload,
  op,
  outpoint,
  output,
  outputBytes,
  p2pkh,
  push,
  requireValue,
  same,
  source,
  uniqueInputs,
  witness,
  type Bytes
} from './bitcoin.js'

export function fixedInvoiceOutputs(payload: Bytes): TransactionOutput[] {
  const pay = fixedInvoicePayout(payload)
  return [
    output(
      1,
      bytes(
        push(payload),
        op('DROP DEPTH 5 NUMEQUALVERIFY SIZE'),
        push(Uint8Array.of(68)),
        op('NUMEQUALVERIFY DUP'),
        push(Uint8Array.of(32)),
        op('SPLIT NIP ROT CAT HASH256 SWAP CAT'),
        push(hex('02ad510100000000000000')),
        op('CAT SWAP SIZE 4 NUMEQUALVERIFY CAT'),
        push(outputBytes(pay)),
        op('ROT CAT HASH256 CAT SWAP SIZE 4 NUMEQUALVERIFY CAT'),
        push(le(1, 4)),
        op('SWAP CAT'),
        push(le(0x41, 4)),
        op('CAT'),
        shortAuthenticator()
      )
    )
  ]
}
export function fixedInvoicePayout(payload: Bytes): TransactionOutput {
  const { p } = decodePayload(payload)
  fields(p, 'profile amount key')
  requireValue(p.profile === URI + 'fixed-key-invoice', 'Wrong invoice profile')
  return output(Number(decimal(p.amount, MAX_MONEY)), p2pkh(hash160(key(p.key))))
}
/** Constructs an unsigned funding plan. The caller must independently verify live source state before signing. */
export function buildFixedInvoicePayment(
  issuance: Transaction,
  digest: Bytes,
  funding: TransactionInput[],
  change: TransactionOutput[],
  maximumFee: number
): Transaction {
  const payload = markerPayload(issuance, digest)
  requireValue(
    same(outputBytes(issuance.outputs[0]), outputBytes(fixedInvoiceOutputs(payload)[0])),
    'Invoice marker script mismatch'
  )
  const tx = new Transaction(
    1,
    [input(issuance, 0), ...funding],
    [fixedInvoicePayout(payload), ...change],
    0
  )
  uniqueInputs(tx)
  const total = tx.inputs.reduce((s, i) => s + BigInt(source(i).satoshis!), 0n)
  const paid = tx.outputs.reduce((s, o) => s + BigInt(o.satoshis!), 0n)
  requireValue(
    total <= MAX_MONEY && total >= paid && total - paid <= BigInt(maximumFee),
    'Insufficient funding or excessive fee'
  )
  const seqHash = hash256(join(tx.inputs.map(i => le(i.sequence ?? 0xffffffff, 4))))
  tx.inputs[0].unlockingScript = witness(
    le(tx.lockTime, 4),
    join(change.map(outputBytes)),
    le(0xffffffff, 4),
    join(funding.map(outpoint)),
    bytes(seqHash, outpoint(tx.inputs[0]))
  )
  return tx
}
