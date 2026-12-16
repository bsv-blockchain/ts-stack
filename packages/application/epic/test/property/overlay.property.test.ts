import { reusableCancellationSuffix } from '../../src/profiles/index.js'
import { test } from 'vitest'
import assert from 'node:assert/strict'
import fc from 'fast-check'
import { LockingScript, PrivateKey, Transaction, UnlockingScript, Utils } from '@bsv/sdk'
import { decodeCode, encodeCode, outpoint, registrationScript } from '../../src/core/index.js'
import { epicLookupQuestion, parseEpicMarker, readEpicQuestion } from '../../src/overlay/index.js'

const MIN_PROPERTY_RUNS = 300
const requestedRuns = Number.parseInt(process.env.FAST_CHECK_NUM_RUNS ?? '', 10)
const requestedSeed = Number.parseInt(process.env.FAST_CHECK_SEED ?? '', 10)
const replayPath = process.env.FAST_CHECK_PATH
fc.configureGlobal({
  numRuns: Number.isSafeInteger(requestedRuns)
    ? Math.max(requestedRuns, MIN_PROPERTY_RUNS)
    : MIN_PROPERTY_RUNS,
  ...(Number.isSafeInteger(requestedSeed) ? { seed: requestedSeed } : {}),
  ...(replayPath ? { path: replayPath } : {})
})

// Each run constructs a transaction and registration script; retain all 300 cases on shared CI runners.
test('overlay keys preserve the exact issued digest and reject a registration bound to another input', () => {
  const p = {
    profile: 'https://brc.dev/epic/v1/bsv-pay',
    payee: Uint8Array.from(new PrivateKey(5).toPublicKey().encode(true) as number[]),
    url: 'https://merchant.example/pay'
  }
  fc.assert(
    fc.property(
      fc.uint8Array({ minLength: 32, maxLength: 32 }),
      fc.integer({ min: 0, max: 0xffffffff }),
      fc.uint8Array({ minLength: 1, maxLength: 49 }),
      (id, vout, nonce) => {
        const txid = Utils.toHex(Array.from(id)),
          payload = { p, c: outpoint(txid, vout), e: nonce }
        const lockingScript = LockingScript.fromBinary(
          registrationScript(payload, reusableCancellationSuffix(p.payee, payload.c))
        )
        const transaction = new Transaction(
          1,
          [{ sourceTXID: txid, sourceOutputIndex: vout, unlockingScript: new UnlockingScript() }],
          [{ satoshis: 1, lockingScript }],
          0
        )
        const { digest } = parseEpicMarker(transaction)
        assert.equal(readEpicQuestion(epicLookupQuestion(digest)), digest)
        assert.throws(() => epicLookupQuestion(digest + '0'))
        const valid = epicLookupQuestion(digest)
        for (const invalid of [
          { ...valid, service: 'ls_other' },
          { ...valid, unexpected: true },
          { ...valid, query: null },
          { ...valid, query: [] },
          { ...valid, query: { hash: digest, net: 'mainnet' } },
          { ...valid, query: { hash: 7 } },
          { ...valid, query: { x: digest } },
          { ...valid, query: { hash: digest + 'x' } }
        ])
          assert.throws(() => readEpicQuestion(invalid))
        const expanded = Uint8Array.from(Utils.toArray(digest, 'hex'))
        assert.deepEqual(decodeCode(encodeCode(expanded, 'epic-unsafe')).digest, expanded)
        transaction.inputs[0].sourceOutputIndex = (vout + 1) >>> 0
        assert.throws(() => parseEpicMarker(transaction))
      }
    )
  )
}, 20_000)
