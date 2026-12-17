import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import {
  SignedEpicCertificationGate,
  type EpicCertificationScope,
  type EpicRegisterCheckpoint
} from '../src/core/index.js'

const product = 'EPIC isolated test artifact'
const artifactDigest = '4a'.repeat(32)
const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const now = 1_767_225_601
const encoder = new TextEncoder()

export function signFixtureRegister(raw: string): Uint8Array<ArrayBuffer> {
  const body = Buffer.from(raw)
  return encoder.encode(
    JSON.stringify({
      payload: body.toString('base64url'),
      signature: sign(null, body, privateKey).toString('base64url')
    })
  )
}

/** Explicit test trust anchor for in-process fixtures. No production root or decision. */
export function fixtureCertification(
  scopes: readonly EpicCertificationScope[],
  allowed = () => true
) {
  const decisions = [...scopes].sort((a, b) => {
    const x = JSON.stringify([a.role, a.profile, a.mode])
    const y = JSON.stringify([b.role, b.profile, b.mode])
    return x < y ? -1 : x > y ? 1 : 0
  })
  const keys = new Set(decisions.map(scope => JSON.stringify(scope)))
  if (keys.size !== decisions.length) throw new Error('duplicate fixture scope')
  let checkpoint: EpicRegisterCheckpoint | undefined
  let epoch = 0
  let previous: boolean | undefined
  let envelope: Uint8Array
  return new SignedEpicCertificationGate({
    product,
    artifactDigest,
    trust: {
      schema: 'tpnil-epic-trust@1',
      publicKey: publicKey.export({ format: 'jwk' }).x!,
      minimumEpoch: 1
    },
    now: () => now,
    async load() {
      const active = allowed()
      if (active !== previous) {
        previous = active
        epoch++
        envelope = signFixtureRegister(
          JSON.stringify({
            schema: 'tpnil-epic-register@1',
            epoch,
            notBefore: now - 1,
            nextUpdate: now + 100,
            decisions: decisions.map(s => ({
              product,
              artifactDigest,
              role: s.role,
              profile: s.profile,
              modes: [s.mode],
              isi: 'ISI-7@0.1.0',
              epoch,
              status: active ? 'active' : 'suspended',
              notBefore: now - 1,
              notAfter: now + 1000,
              nextUpdate: now + 100,
              evidenceDigest: createHash('sha256').update(JSON.stringify(s)).digest('hex')
            }))
          })
        )
      }
      return envelope
    },
    checkpoint: {
      async observe(value) {
        if (
          checkpoint &&
          (value.epoch < checkpoint.epoch ||
            (value.epoch === checkpoint.epoch && value.digest !== checkpoint.digest))
        )
          return false
        checkpoint = value
        return true
      }
    }
  })
}
