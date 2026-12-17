// src/capabilities/wallet-login.ts
import type { Capability, CapabilityContext, BaseBuilder } from '../types.js'
import { bsvImport } from '../scaffold/base-app.js'
import { layoutHasRole } from '../engine.js'
import { sectionLines } from './section-lines.js'

const WALLET_LOGIN_PAGE = `import { useState } from 'react'
import { Link, useInRouterContext } from 'react-router-dom'
import { ConnectWallet } from './ConnectWallet.js'
import { useWallet } from './useWallet.js'
import { createAuthProof } from './auth.js'
import { getServerIdentity, readIdentityKeyResponse } from './serverIdentity.js'
import { apiFetch } from './apiClient.js'

export function WalletLogin () {
  const { wallet, connected, identityKey } = useWallet()
  // Link needs a React Router; outside one (an app without routes) the back link is a plain anchor.
  const inRouter = useInRouterContext()
  const [result, setResult] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  // --- demo activity log (safe to delete) ---
  const [log, setLog] = useState<string[]>([])
  const step = (m: string): void => setLog(l => [...l, m])
  // --- end demo activity log ---
  const login = async () => {
    setError(null); setResult(null); setLog([])
    if (wallet == null) return
    try {
      step('Fetching the server identity (GET /api/identity)…')
      const counterparty = await getServerIdentity()
      step('Server identity: ' + counterparty.slice(0, 16) + '…')
      step('Signing a login proof with your wallet (action: login)…')
      const proof = await createAuthProof(wallet, { counterparty, action: 'login' })
      step('POST /api/login — sending the proof to the server')
      const res = await apiFetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(proof) })
      if (!res.ok) { step('✗ Server rejected the proof (' + String(res.status) + ')'); setError('login failed: ' + String(res.status)); return }
      const loggedInIdentity = await readIdentityKeyResponse(res)
      step('✓ Proof valid — the server trusts this identity')
      if (identityKey !== null && loggedInIdentity !== identityKey) throw new Error('server returned another wallet identity')
      setResult(loggedInIdentity)
    } catch (e) { step('✗ ' + String(e)); setError(String(e)) }
  }
  return (
    <main className="bsv-page">
      {inRouter ? <Link className="bsv-back" to="/">← Back to home</Link> : <a className="bsv-back" href="/">← Back to home</a>}
      <h1>Login</h1>
      <p>Prove your identity to the server with your wallet — no password.</p>
      <ConnectWallet />
      {connected && <button className="bsv-btn" onClick={() => { void login() }}>Login with wallet</button>}
      {result != null && <p>✓ Logged in as <code>{result.slice(0, 16)}…</code></p>}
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

const HOOK = `// Wallet login: prove identity with the connected wallet, then POST the proof.
import { useCallback } from 'react'
import { useWallet } from './useWallet.js'
import { createAuthProof } from './auth.js'
import { getServerIdentity, readIdentityKeyResponse, requireIdentityKey } from './serverIdentity.js'
import { apiFetch } from './apiClient.js'

// serverIdentityKey is optional: when omitted it's fetched from GET /api/identity.
export interface UseWalletLoginOptions { serverIdentityKey?: string, loginEndpoint?: string }

export function useWalletLogin (opts: UseWalletLoginOptions = {}) {
  const { wallet, identityKey } = useWallet()
  const login = useCallback(async (): Promise<{ identityKey: string }> => {
    if (wallet === null) throw new Error('connect a wallet first (initializeWallet / relay)')
    const counterparty = requireIdentityKey(opts.serverIdentityKey ?? await getServerIdentity())
    const proof = await createAuthProof(wallet, { counterparty, action: 'login' })
    const res = await apiFetch(opts.loginEndpoint ?? '/api/login', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(proof)
    })
    if (!res.ok) throw new Error('login failed: ' + String(res.status))
    const loggedInIdentity = await readIdentityKeyResponse(res)
    if (identityKey !== null && loggedInIdentity !== identityKey) throw new Error('server returned another wallet identity')
    return { identityKey: loggedInIdentity }
  }, [wallet, identityKey, opts.serverIdentityKey, opts.loginEndpoint])
  return { login, identityKey, connected: wallet !== null }
}
`

const ROUTE = `// Express login route. Mount: app.post('/api/login', loginRoute(serverWallet))
import type { Request, Response } from 'express'
import { verifyAuthProof, type ProofVerifierWallet } from './auth.js'
import { consumeNonce } from './nonceStore.js'

export function loginRoute (serverWallet: ProofVerifierWallet) {
  return async (req: Request, res: Response): Promise<void> => {
    if (req.body == null || typeof req.body !== 'object') { res.status(400).json({ error: 'expected a JSON auth proof' }); return }
    const result = await verifyAuthProof(serverWallet, req.body, { action: 'login' }, consumeNonce)
    if (!result.valid) { res.status(401).json({ error: 'invalid proof' }); return }
    res.json({ identityKey: result.identityKey })
  }
}
`

// Each side's files and settings are listed only when the layout writes that side.
const CLIENT_USAGE = `- \`WalletLogin.tsx\` (client page) — login UI at \`/login\`; resolves the counterparty via \`getServerIdentity()\` and shows a step-by-step activity log of the exchange.
- \`useWalletLogin.tsx\` (client hook) — \`const { login } = useWalletLogin()\` for a custom UI; pass \`{ serverIdentityKey }\` to pin a key instead of auto-fetching.`
const SERVER_USAGE = `- \`loginRoute.ts\` (server) — \`app.post('/api/login', loginRoute(serverWallet))\`; verifies the proof and returns \`{ identityKey }\`.`
const CLIENT_ENV = `- Client (in the client's \`bsv/config.ts\`): \`API_BASE_URL\` (default \`http://localhost:3000\`, override with \`VITE_API_URL\`).`
const SERVER_ENV = `- Server environment (new glued projects read it in the server's \`bsv/config.ts\`; otherwise your server entry reads \`process.env\`): \`SERVER_PRIVATE_KEY\` (the \`serverWallet\` key; random dev fallback), \`PORT\`, \`CLIENT_ORIGIN\` (browser CORS sharing only, not authorization), \`SERVER_ORIGIN\` (address a phone uses to reach the server for wallet pairing; to pair a phone in development, an HTTPS tunnel URL; \`http://<your LAN IP>:<your server port>\` pairs only with wallets that enable local-network HTTP). Production requires explicit stable key and HTTPS origin values.`
// The session sketch extends loginRoute.ts, so it needs the server side.
const SERVER_SESSION = `After \`/api/login\` verifies the proof you hold a trusted \`identityKey\`; mint a session from it however your app prefers. A minimal JWT example with \`jose\` (read a secret from env, like \`serverWallet\` does its key):
\`\`\`ts
import { SignJWT, jwtVerify } from 'jose'
const secretText = process.env.JWT_SECRET
if (secretText == null || new TextEncoder().encode(secretText).byteLength < 32) throw new Error('JWT_SECRET must contain at least 32 bytes')
const secret = new TextEncoder().encode(secretText)
// in loginRoute, once the proof verifies:
const token = await new SignJWT({ sub: result.identityKey }).setProtectedHeader({ alg: 'HS256' }).setExpirationTime('7d').sign(secret)
res.cookie('session', token, { httpOnly: true, secure: true, sameSite: 'lax' }) // or return it for a bearer header
// guard a route: const { payload } = await jwtVerify(token, secret) // payload.sub === identityKey
\`\`\`
- Swap the in-memory nonce store in \`loginRoute.ts\` for Redis/DB in production.`
// Frontend-only: the login route lives in the user's own backend.
const CLIENT_ONLY_SESSION = `Your backend's \`POST /api/login\` verifies the proof (\`verifyAuthProof\` from \`auth.ts\`); mint a session there from the trusted \`identityKey\` it yields.`

function agentsSection(ctx: CapabilityContext): string {
  const client = layoutHasRole(ctx.layout, 'client')
  const server = layoutHasRole(ctx.layout, 'server')
  return `## wallet-login

Passwordless login: the connected wallet signs a proof with \`action: 'login'\`, the server verifies it, and you get a trusted \`identityKey\` — no password, no shared secret.

### How it works
- The client fetches the server's identity key (\`GET /api/identity\`) under the configured API origin's HTTPS/local-development authority, uses it as the proof \`counterparty\`, signs a login proof with the wallet, and POSTs it through the same redirect-free bounded client. Pass \`serverIdentityKey\` to pin an independently validated key when endpoint trust alone is insufficient.
- The server verifies the signature with its \`serverWallet\` and consumes a single-use nonce (replay protection), then trusts the \`identityKey\` the proof was signed by.
- That verified \`identityKey\` is the whole BSV-specific step. What you do next — issue a session, create a user — is your app's call (see *Future integrations*).${client ? ' The demo page renders each step so you can watch the exchange.' : ''}

### How it's used
${sectionLines(client && CLIENT_USAGE, server && SERVER_USAGE)}

### Environment
${sectionLines(client && CLIENT_ENV, server && SERVER_ENV)}

### Future integrations — turn login into a session
${server ? SERVER_SESSION : CLIENT_ONLY_SESSION}
- Persist a user record keyed by \`identityKey\` on first login.
`
}

export const walletLogin: Capability = {
  id: 'wallet-login',
  title: 'Wallet login (passwordless, BRC-103 proof)',
  description: 'Prove identity with the connected wallet; server verifies the proof.',
  requires: ['wallet-connect'],
  roles: ['client', 'server'],
  files: () => ({
    client: [
      { path: 'WalletLogin.tsx', content: WALLET_LOGIN_PAGE },
      { path: 'useWalletLogin.tsx', content: HOOK }
    ],
    server: [{ path: 'loginRoute.ts', content: ROUTE }]
  }),
  baseEdits: ({ builder, ctx }: { builder: BaseBuilder; ctx: CapabilityContext }) => {
    builder.app.routes.push({
      path: '/login',
      component: 'WalletLogin',
      importPath: bsvImport(ctx, 'WalletLogin'),
      label: 'Wallet login'
    })
    builder.server.imports.push(`import { loginRoute } from '${bsvImport(ctx, 'loginRoute.js')}'`)
    builder.server.routes.push("app.post('/api/login', loginRoute(serverWallet))")
  },
  npmDependencies: () => ({
    client: { react: '>=18' },
    server: { express: '^5.0.0' }
  }),
  agentsSection
}
