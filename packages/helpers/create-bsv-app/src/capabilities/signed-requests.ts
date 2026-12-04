import type { Capability, CapabilityContext, BaseBuilder } from '../types.js'
import { bsvImport } from '../scaffold/base-app.js'
import { layoutHasRole } from '../engine.js'
import { sectionLines } from './section-lines.js'

const SIGNED_REQUEST = `// Create a signed request: an @bsv/auth proof bound to a route (action) + body.
import type { WalletInterface } from '@bsv/sdk'
import { createAuthProof, type AuthProof, type RequestBody } from './auth.js'

export async function createSignedRequest (
  wallet: WalletInterface,
  opts: { serverIdentityKey: string, action: string, body?: RequestBody }
): Promise<AuthProof> {
  return await createAuthProof(wallet, { counterparty: opts.serverIdentityKey, action: opts.action, body: opts.body })
}
`

const USE_SIGNED_REQUEST = `// Hook: signedFetch attaches a proof bound to the route + JSON body.
import { useCallback } from 'react'
import { useWallet } from './useWallet.js'
import { createSignedRequest } from './signedRequest.js'
import { getServerIdentity, requireIdentityKey } from './serverIdentity.js'
import { apiFetch } from './apiClient.js'
import type { RequestBody } from './auth.js'

// serverIdentityKey is optional: when omitted it's fetched from GET /api/identity.
export function useSignedRequest (serverIdentityKey?: string) {
  const { wallet } = useWallet()
  const signedFetch = useCallback(async (url: string, opts: { action: string, body?: RequestBody }): Promise<Response> => {
    if (wallet === null) throw new Error('connect a wallet first')
    const counterparty = requireIdentityKey(serverIdentityKey ?? await getServerIdentity())
    const proof = await createSignedRequest(wallet, { serverIdentityKey: counterparty, action: opts.action, body: opts.body })
    return await apiFetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ proof, body: opts.body })
    })
  }, [wallet, serverIdentityKey])
  return { signedFetch, connected: wallet !== null }
}
`

const SIGNED_REQUEST_DEMO = `import { useState } from 'react'
import { Link, useInRouterContext } from 'react-router-dom'
import { ConnectWallet } from './ConnectWallet.js'
import { useSignedRequest } from './useSignedRequest.js'
import { readApiJson } from './apiClient.js'

export function SignedRequestDemo () {
  const { signedFetch, connected } = useSignedRequest()
  // Link needs a React Router; outside one (an app without routes) the back link is a plain anchor.
  const inRouter = useInRouterContext()
  const [result, setResult] = useState<unknown>(null)
  const [error, setError] = useState<string | null>(null)
  // --- demo activity log (safe to delete) ---
  const [log, setLog] = useState<string[]>([])
  const step = (m: string): void => setLog(l => [...l, m])
  // --- end demo activity log ---
  const send = async () => {
    setError(null); setResult(null); setLog([])
    try {
      step('Signing a request proof (action: echo) bound to the body…')
      step('POST /api/echo — sending { proof, body }')
      const res = await signedFetch('/api/echo', { action: 'echo', body: { hello: 'world' } })
      if (!res.ok) { step('✗ Server rejected the request (' + String(res.status) + ')'); setError('request failed: ' + String(res.status)); return }
      step('✓ Signature valid — server processed the request')
      setResult(await readApiJson(res))
    } catch (e) { step('✗ ' + String(e)); setError(String(e)) }
  }
  return (
    <main className="bsv-page">
      {inRouter ? <Link className="bsv-back" to="/">← Back to home</Link> : <a className="bsv-back" href="/">← Back to home</a>}
      <h1>Signed Request Demo</h1>
      <p>Authenticate a single API call: sign the request with your wallet, verify it server-side.</p>
      <ConnectWallet />
      {connected && <button className="bsv-btn" onClick={() => { void send() }}>Send signed echo</button>}
      {result != null && <pre className="bsv-result">{JSON.stringify(result, null, 2)}</pre>}
      {error != null && <p className="bsv-err">{error}</p>}
      {/* --- demo activity log (safe to delete) --- */}
      {log.length > 0 && (
        <ol className="bsv-log">
          {log.map((m, i) => <li key={i}>{m}</li>)}
        </ol>
      )}
      {/* --- end demo activity log --- */}
    </main>
  )
}
`

const VERIFY = `// Framework-agnostic verification of a signed request. Works in Express, Next API
// routes, Fastify — it's a plain function. Pass your own single-use nonce store.
import { verifyAuthProof, type AuthProof, type ProofVerifierWallet, type RequestBody } from './auth.js'

export async function verifySignedRequest (
  serverWallet: ProofVerifierWallet,
  proof: AuthProof,
  opts: { action: string, body?: RequestBody },
  consumeNonce: (nonce: string, expiresAt: Date) => boolean | Promise<boolean>
): Promise<{ valid: boolean, identityKey?: string, error?: string }> {
  return await verifyAuthProof(serverWallet, proof, { action: opts.action, body: opts.body }, consumeNonce)
}
`

// Each side's files are listed only when the layout writes that side.
const CLIENT_USAGE = `- \`signedRequest.ts\` / \`useSignedRequest.ts\` (client) — \`const { signedFetch } = useSignedRequest()\`; \`signedFetch('/api/thing', { action: 'thing', body })\`. Counterparty auto-discovery trusts the configured API origin; pass \`useSignedRequest(serverIdentityKey)\` to pin an independently validated key.
- \`SignedRequestDemo.tsx\` (client page) — interactive demo at \`/signed-demo\`: connect, send a signed echo to \`/api/echo\`, watch the steps + JSON result.`
const SERVER_USAGE = `- \`verifySignedRequest.ts\` (server) — \`verifySignedRequest(serverWallet, proof, { action, body }, consumeNonce)\`; call it from any backend (Express/Next/Fastify) before trusting \`identityKey\`.`
// Without a server, nothing generated answers the demo's signed calls.
const CLIENT_ONLY_VERIFY = `- Your backend must provide \`POST /api/echo\` (or your own route) and verify the proof there before trusting \`identityKey\`: \`verifyAuthProof\` from \`auth.ts\`, which the generated server's \`verifySignedRequest\` wraps.`

function agentsSection(ctx: CapabilityContext): string {
  const client = layoutHasRole(ctx.layout, 'client')
  const server = layoutHasRole(ctx.layout, 'server')
  return `## signed-requests

Authenticate individual API calls: sign a proof bound to a route (\`action\`) + request \`body\`, send it with the request, verify it server-side. Same proof primitive as login, plus a body — one round-trip, no handshake, framework-agnostic.

### How it works
- For each call the client signs a proof over \`{ counterparty: serverIdentity, action, body }\` and sends \`{ proof, body }\` to the route.
- The server re-derives the same binding and verifies the signature (and a single-use nonce) before trusting the caller's \`identityKey\`. Because the proof is bound to the exact action + body, it can't be replayed against another route or with a tampered payload.
- It's stateless — there's no session; every request carries its own authentication.${client ? " The demo page narrates the steps and shows the server's JSON reply." : ''}

### How it's used
${sectionLines(client && CLIENT_USAGE, server && SERVER_USAGE, !server && CLIENT_ONLY_VERIFY)}

### Future integrations
- Back the \`consumeNonce\` callback with Redis/DB so replay protection holds across processes and restarts.
- Gate real endpoints: verify, then authorize the \`identityKey\` (allow-list, roles, ownership checks).
- Bind extra context into the \`body\` (timestamps, resource ids) for tighter, per-resource authentication.
`
}

export const signedRequests: Capability = {
  id: 'signed-requests',
  title: 'Signed requests (per-call BRC-103 auth)',
  description: 'Sign API calls bound to a route + body; verify with a framework-agnostic function.',
  requires: ['wallet-connect'],
  roles: ['client', 'server'],
  files: () => ({
    client: [
      { path: 'signedRequest.ts', content: SIGNED_REQUEST },
      { path: 'useSignedRequest.ts', content: USE_SIGNED_REQUEST },
      { path: 'SignedRequestDemo.tsx', content: SIGNED_REQUEST_DEMO }
    ],
    server: [{ path: 'verifySignedRequest.ts', content: VERIFY }]
  }),
  baseEdits: ({ builder, ctx }: { builder: BaseBuilder; ctx: CapabilityContext }) => {
    builder.app.routes.push({
      path: '/signed-demo',
      component: 'SignedRequestDemo',
      importPath: bsvImport(ctx, 'SignedRequestDemo'),
      label: 'Signed request demo'
    })
    builder.server.imports.push(
      `import { verifySignedRequest } from '${bsvImport(ctx, 'verifySignedRequest.js')}'`,
      `import { consumeNonce } from '${bsvImport(ctx, 'nonceStore.js')}'`
    )
    builder.server.routes.push(
      "app.post('/api/echo', async (req, res) => { if (req.body == null || typeof req.body !== 'object' || req.body.proof == null) { res.status(400).json({ error: 'expected a JSON body { proof, body }' }); return }; const { proof, body } = req.body; const r = await verifySignedRequest(serverWallet, proof, { action: 'echo', body }, consumeNonce); if (!r.valid) { res.status(401).json({ error: 'invalid proof' }); return }; res.json({ valid: true, identityKey: r.identityKey }) })"
    )
  },
  npmDependencies: () => ({
    client: { react: '>=18' },
    server: {}
  }),
  agentsSection
}
