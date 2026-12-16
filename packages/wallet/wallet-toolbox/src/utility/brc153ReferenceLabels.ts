import { toArray, toBase64, toHex } from '@bsv/sdk/primitives/utils'

export const BRC153_REFERENCE_PREFIX = 'reference '

/**
 * Build the BRC-153 synthetic listActions label for an action reference.
 * Encodes reference bytes as lowercase hex (labels are lowercased by validation).
 */
export function makeBrc153ReferenceLabel(referenceBase64: string): string {
  const bytes = toArray(referenceBase64, 'base64')
  return `${BRC153_REFERENCE_PREFIX}${toHex(bytes)}`
}

/**
 * True iff the label uses the reserved BRC-153 reference prefix.
 */
export function isBrc153ReferenceLabel(label: string): boolean {
  return label.startsWith(BRC153_REFERENCE_PREFIX)
}

/**
 * Ensure labels contain exactly one wallet-authored `reference <hex>`.
 * Any existing reserved-prefix labels are replaced.
 */
export function applyBrc153ReferenceLabel(labels: string[], referenceBase64: string): string[] {
  const next = labels.filter(label => !isBrc153ReferenceLabel(label))
  next.push(makeBrc153ReferenceLabel(referenceBase64))
  return next
}

/**
 * Parse a BRC-153 synthetic reference label back to the BRC-100 Base64String reference.
 * Returns undefined if the label is not a valid reference label.
 */
export function parseBrc153ReferenceLabel(label: string): string | undefined {
  if (!label.startsWith(BRC153_REFERENCE_PREFIX)) return undefined
  const hex = label.slice(BRC153_REFERENCE_PREFIX.length)
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-f]+$/.test(hex)) return undefined
  return toBase64(toArray(hex, 'hex'))
}

/**
 * A BRC-153 reference label is not a stored tx label. It selects
 * `transactions.reference` so one action can be read without loading labels
 * for every other action. Conflicting reference labels cannot match one row.
 */
export function partitionBrc153ReferenceLabels(labels: string[]): {
  labels: string[]
  reference?: string
  conflict: boolean
} {
  const remaining: string[] = []
  let reference: string | undefined
  for (const label of labels) {
    const parsed = parseBrc153ReferenceLabel(label)
    if (parsed == null) {
      remaining.push(label)
      continue
    }
    if (reference !== undefined && reference !== parsed) return { labels: remaining, conflict: true }
    reference = parsed
  }
  return reference === undefined
    ? { labels: remaining, conflict: false }
    : { labels: remaining, reference, conflict: false }
}
