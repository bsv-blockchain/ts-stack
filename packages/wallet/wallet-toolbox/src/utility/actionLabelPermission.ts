/** Display-only interpretation of DPACP action-label scopes. Never grants access. */
export function parseActionLabelPermission(
  securityLevel: number,
  protocol: string
): {
  label: string
  operation: 'apply' | 'list' | 'both'
  title: string
  description: string
  metadataProtocol: string
} | null {
  if (securityLevel !== 1) return null
  const scoped = /^admin label (apply|list) (.+)$/s.exec(protocol)
  const legacy = /^action label (.+)$/s.exec(protocol)
  if (!scoped && !legacy) return null
  const label = scoped?.[2] ?? legacy![1]
  const operation = scoped ? (scoped[1] as 'apply' | 'list') : 'both'
  let title: string
  let description: string
  if (operation === 'apply') {
    title = 'Add transaction labels'
    description = `Add “${label}” to transactions the app creates.`
  } else if (operation === 'list') {
    title = 'Read labeled history'
    description = `Read wallet transactions labeled “${label}”, including matching activity from other apps.`
  } else {
    title = 'Label access: apply and read'
    description = `Apply “${label}” to new transactions and read all matching wallet history. This existing grant covers both operations.`
  }
  return { label, operation, title, description, metadataProtocol: `action label ${label}` }
}
