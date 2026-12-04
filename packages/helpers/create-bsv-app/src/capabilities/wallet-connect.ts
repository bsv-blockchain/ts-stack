// src/capabilities/wallet-connect.ts
import type { Capability, CapabilityContext, BaseBuilder } from '../types.js'
import { bsvImport, SERVER_ORIGIN_CONFIG } from '../scaffold/base-app.js'
import { layoutHasRole } from '../engine.js'
import { sectionLines } from './section-lines.js'
import { BSV_AUTH_RANGE, BSV_SDK_RANGE, WALLET_RELAY_RANGE } from './versions.js'

const AUTH_UTIL = `// Shared, framework-agnostic auth-proof helpers built on @bsv/auth (BRC-103).
// One primitive: sign a proof bound to { action, body? }, verify it on the server.
import { AuthProofClient, AuthProofServer, type AuthProof, type ProofSignerWallet, type ProofVerifierWallet, type RequestBody } from '@bsv/auth'

export type { AuthProof, ProofVerifierWallet, RequestBody }

export async function createAuthProof (
  wallet: ProofSignerWallet,
  opts: { counterparty: string, action: string, body?: RequestBody }
): Promise<AuthProof> {
  const client = new AuthProofClient()
  return await client.createAuthProof({ wallet, counterparty: opts.counterparty, action: opts.action, body: opts.body })
}

export async function verifyAuthProof (
  serverWallet: ProofVerifierWallet,
  proof: AuthProof,
  opts: { action: string, body?: RequestBody },
  consumeNonce: (nonce: string, expiresAt: Date) => boolean | Promise<boolean>
): Promise<{ valid: boolean, identityKey?: string, error?: string }> {
  const server = new AuthProofServer()
  return await server.verifyAuthProof({ wallet: serverWallet, proof, action: opts.action, body: opts.body, consumeNonce })
}
`

const ACQUISITION = `// Desktop/extension wallet acquisition via @bsv/sdk WalletClient('auto').
import { WalletClient, type WalletInterface } from '@bsv/sdk'

export async function connectDesktopWallet (): Promise<{ wallet: WalletInterface, identityKey: string }> {
  const wallet = new WalletClient('auto')
  const { authenticated } = await wallet.isAuthenticated()
  if (!authenticated) throw new Error('No authenticated desktop wallet found')
  const { publicKey } = await wallet.getPublicKey({ identityKey: true })
  return { wallet, identityKey: publicKey }
}
`

function clientConfig(ctx: CapabilityContext): string {
  return `// Centralized client configuration. Vite loads VITE_-prefixed vars from client/.env.
// Base URL of the server API. Defaults to the dev server; set VITE_API_URL in production
// (or whenever the client is served from a different origin than the API).
const configuredApiUrl = import.meta.env.VITE_API_URL
// vite.config.ts fails a production build without VITE_API_URL. A build that skipped that check still loads (a
// throw here would leave the bundler only the throw, so a blank page), and every API call reports this instead.
export const API_CONFIG_ERROR = import.meta.env.PROD && configuredApiUrl == null
  ? 'VITE_API_URL was not set when this app was built: set it to your API\\'s HTTPS URL and build again'
  : null
const parsedApiUrl = new URL(configuredApiUrl ?? 'http://localhost:3000')
const localDevelopment = parsedApiUrl.protocol === 'http:' &&
  (parsedApiUrl.hostname === 'localhost' || parsedApiUrl.hostname === '127.0.0.1' || parsedApiUrl.hostname === '[::1]')
if ((parsedApiUrl.protocol !== 'https:' && !localDevelopment) || parsedApiUrl.username !== '' ||
    parsedApiUrl.password !== '' || parsedApiUrl.search !== '' || parsedApiUrl.hash !== '') {
  throw new Error('VITE_API_URL must be credential-free HTTPS (or exact HTTP localhost development)')
}
export const API_BASE_URL = parsedApiUrl.href.replace(/\\/$/, '')
export const API_ORIGIN = parsedApiUrl.origin

// The scaffolded network default is concrete and can be overridden per deployment.
const configuredNetwork = import.meta.env.VITE_BSV_NETWORK ?? '${ctx.network}'
if (configuredNetwork !== 'main' && configuredNetwork !== 'test' && configuredNetwork !== 'ttn') {
  throw new Error('VITE_BSV_NETWORK must be main, test, or ttn')
}
export const BSV_NETWORK: 'main' | 'test' | 'ttn' = configuredNetwork
`
}

const API_CLIENT = `// One bounded client for every generated API request. It refuses redirects so
// proofs, identities, and future credentials never move to another network authority.
import { API_BASE_URL, API_CONFIG_ERROR, API_ORIGIN } from './config.js'

const API_TIMEOUT_MS = 10_000
const MAX_API_REQUEST_BYTES = 1024 * 1024
const MAX_API_RESPONSE_BYTES = 1024 * 1024

function endpointUrl (path: string): string {
  if (!/^\\/[A-Za-z0-9/_-]*$/.test(path) || path.includes('..')) {
    throw new TypeError('API endpoint must be a safe absolute path')
  }
  return API_BASE_URL + path
}

function contentLength (response: Response): number | undefined {
  // Fetch exposes decoded response bytes while some implementations retain the
  // encoded Content-Length. The streaming ceiling below remains authoritative.
  if (response.headers.get('content-encoding') !== null) return undefined
  const value = response.headers.get('content-length')
  if (value === null) return undefined
  if (!/^(?:0|[1-9]\\d*)$/.test(value)) throw new Error('API response has an invalid Content-Length')
  const length = Number(value)
  if (!Number.isSafeInteger(length)) throw new Error('API response has an invalid Content-Length')
  return length
}

async function readBoundedBody (response: Response): Promise<Uint8Array<ArrayBuffer>> {
  const declared = contentLength(response)
  if (declared !== undefined && declared > MAX_API_RESPONSE_BYTES) {
    throw new Error('API response exceeds the byte limit')
  }
  if (response.body === null) return new Uint8Array()
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_API_RESPONSE_BYTES) {
        await reader.cancel()
        throw new Error('API response exceeds the byte limit')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  if (declared !== undefined && declared !== total) {
    throw new Error('API response length does not match Content-Length')
  }
  const body = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength }
  return body
}

export async function apiFetch (path: string, init: RequestInit = {}): Promise<Response> {
  if (API_CONFIG_ERROR !== null) throw new Error(API_CONFIG_ERROR)
  if (init.body != null && typeof init.body !== 'string') {
    throw new TypeError('API request body must be a string')
  }
  if (typeof init.body === 'string' && new TextEncoder().encode(init.body).byteLength > MAX_API_REQUEST_BYTES) {
    throw new Error('API request exceeds the byte limit')
  }
  const controller = new AbortController()
  const timer = setTimeout(() => { controller.abort() }, API_TIMEOUT_MS)
  try {
    const response = await fetch(endpointUrl(path), {
      ...init,
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: controller.signal
    })
    if (response.redirected || (response.url !== '' && new URL(response.url).origin !== API_ORIGIN)) {
      throw new Error('API response changed network authority')
    }
    const body = await readBoundedBody(response)
    const headers = new Headers(response.headers)
    headers.delete('content-encoding')
    headers.delete('content-length')
    return new Response(body.length === 0 ? null : body, {
      status: response.status,
      statusText: response.statusText,
      headers
    })
  } finally {
    clearTimeout(timer)
  }
}

export async function readApiJson (response: Response): Promise<unknown> {
  const bytes = new Uint8Array(await response.arrayBuffer())
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new Error('API response is not valid UTF-8')
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('API response is not valid JSON')
  }
}
`

const NONCE_STORE = `// Bounded in-memory replay protection for the generated development server.
// Replace this with an atomic Redis/DB implementation before horizontally scaling.
const usedNonces = new Map<string, number>()
const MAX_NONCES = 10_000

function pruneExpired (now: number): void {
  for (const [nonce, expiresAt] of usedNonces) {
    if (expiresAt <= now) usedNonces.delete(nonce)
  }
}

export function consumeNonce (nonce: string, expiresAt: Date): boolean {
  const now = Date.now()
  pruneExpired(now)
  if (expiresAt.getTime() <= now || usedNonces.has(nonce) || usedNonces.size >= MAX_NONCES) return false
  usedNonces.set(nonce, expiresAt.getTime())
  return true
}
`

const SERVER_IDENTITY = `// Fetch the configured API's identity public key once and cache it.
// This is endpoint/TLS trust, not independent key authentication. Pass a pinned key to
// the login/signed-request hooks when the application requires identity continuity.
import { PublicKey } from '@bsv/sdk'
import { apiFetch, readApiJson } from './apiClient.js'

let cached: string | null = null
let pending: Promise<string> | null = null

export function requireIdentityKey (value: unknown): string {
  if (typeof value !== 'string' || !/^(?:02|03)[0-9a-f]{64}$/.test(value)) {
    throw new Error('server returned an invalid identity key')
  }
  try {
    if (PublicKey.fromString(value).toString() !== value) throw new Error()
  } catch {
    throw new Error('server returned an invalid identity key')
  }
  return value
}

export async function readIdentityKeyResponse (response: Response): Promise<string> {
  const parsed = await readApiJson(response)
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed) ||
      (Object.getPrototypeOf(parsed) !== Object.prototype && Object.getPrototypeOf(parsed) !== null) ||
      Object.getOwnPropertySymbols(parsed).length !== 0) {
    throw new Error('server returned an invalid identity response')
  }
  const descriptors = Object.getOwnPropertyDescriptors(parsed)
  if (Object.keys(descriptors).length !== 1 || !Object.prototype.hasOwnProperty.call(descriptors, 'identityKey') ||
      Object.values(descriptors).some(property => property.get != null || property.set != null)) {
    throw new Error('server returned an invalid identity response')
  }
  return requireIdentityKey(descriptors.identityKey?.value)
}

export async function getServerIdentity (endpoint = '/api/identity'): Promise<string> {
  if (cached !== null) return cached
  pending ??= (async () => {
    const res = await apiFetch(endpoint)
    if (!res.ok) throw new Error('failed to fetch server identity: ' + String(res.status))
    const identityKey = await readIdentityKeyResponse(res)
    cached = identityKey
    return identityKey
  })()
  try {
    return await pending
  } finally {
    pending = null
  }
}
`

const RELAY_CONTEXT = `// Relay-session context: wraps @bsv/wallet-relay's hook so a single relay client
// (mobile QR / remote wallet) lives above the router. Port/extend from your app as needed.
// Read it with the useWalletConnection hook (useWalletConnection.ts).
import type { ReactNode } from 'react'
import { useWalletRelayClient } from '@bsv/wallet-relay/react'
import { API_BASE_URL } from './config.js'
import { WalletConnectionCtx } from './useWalletConnection.js'

export function WalletConnectionProvider ({ children, apiUrl = API_BASE_URL }: { children: ReactNode, apiUrl?: string }) {
  // apiUrl points at the server running the WalletRelayService (REST /api/session + WS /ws).
  // Dev builds accept the server's ws://<LAN IP> relay URL so a phone can pair over the LAN.
  const relay = useWalletRelayClient({ apiUrl, autoCreate: false, allowLocalNetworkHttp: import.meta.env.DEV })
  return <WalletConnectionCtx.Provider value={relay}>{children}</WalletConnectionCtx.Provider>
}
`

// Context and hook live apart from the provider so React Fast Refresh (and its lint rule) keep working.
const USE_RELAY = `// The relay session from WalletConnectionProvider (WalletConnectionContext.tsx).
import { createContext, useContext } from 'react'
import type { useWalletRelayClient } from '@bsv/wallet-relay/react'

export type RelayValue = ReturnType<typeof useWalletRelayClient>
export const WalletConnectionCtx = createContext<RelayValue | null>(null)

export function useWalletConnection (): RelayValue {
  const v = useContext(WalletConnectionCtx)
  if (v === null) throw new Error('useWalletConnection must be used within WalletConnectionProvider')
  return v
}
`

const USE_WALLET = `// App-wide wallet state from WalletProvider (WalletContext.tsx): const { wallet, connected } = useWallet().
import { createContext, useContext } from 'react'
import type { WalletInterface } from '@bsv/sdk'

export type ConnectStatus = 'disconnected' | 'connecting' | 'choosing' | 'pairing' | 'connected'
export interface WalletState {
  wallet: WalletInterface | null
  identityKey: string | null
  connected: boolean
  status: ConnectStatus
  /** Why the last connect or pairing attempt failed, as the wallet or relay said it; null otherwise. */
  error: string | null
  connect: () => Promise<void>          // desktop-first; on failure -> 'choosing'
  connectMobile: () => Promise<void>    // relay QR -> 'pairing'
  cancel: () => void
}
export const WalletCtx = createContext<WalletState | null>(null)

export function useWallet (): WalletState {
  const v = useContext(WalletCtx)
  if (v === null) throw new Error('useWallet must be used within WalletProvider')
  return v
}
`

// Up to 1.3.0 each provider file created its own context and exported the hook. Add mode keeps such a
// file, so the hook file re-exports from it instead of creating a second, unprovided context.
const LEGACY_NOTE = `// Legacy wiring: the provider file was generated by an older create-bsv-app and still owns the context,
// so this file re-exports its hook. To migrate, see "Legacy wallet wiring" in AGENTS.md.`

/** Hook files whose older provider file may still export the hook, with the re-export used then. */
export const LEGACY_HOOKS: Array<{
  hook: string
  provider: string
  exported: RegExp
  shim: string
}> = [
  {
    hook: 'useWallet.ts',
    provider: 'WalletContext.tsx',
    exported: /export function useWallet\b/,
    shim: `${LEGACY_NOTE}\nexport { useWallet, type ConnectStatus } from './WalletContext.js'\n`
  },
  {
    hook: 'useWalletConnection.ts',
    provider: 'WalletConnectionContext.tsx',
    exported: /export function useWalletConnection\b/,
    shim: `${LEGACY_NOTE}\nexport { useWalletConnection } from './WalletConnectionContext.js'\n`
  }
]

const WALLET_CONTEXT = `// App-wide wallet state + connect state machine (desktop-first, relay fallback). Read it with the useWallet hook.
import { useState, useCallback, useEffect, type ReactNode } from 'react'
import type { WalletInterface } from '@bsv/sdk'
import { connectDesktopWallet } from './walletAcquisition.js'
import { useWalletConnection } from './useWalletConnection.js'
import { WalletCtx, type ConnectStatus } from './useWallet.js'

function errorMessage (e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export function WalletProvider ({ children }: { children: ReactNode }) {
  const relay = useWalletConnection()
  const [wallet, setWallet] = useState<WalletInterface | null>(null)
  const [identityKey, setIdentityKey] = useState<string | null>(null)
  const [status, setStatus] = useState<ConnectStatus>('disconnected')
  const [error, setError] = useState<string | null>(null)
  const [source, setSource] = useState<'desktop' | 'relay' | null>(null)

  const connect = useCallback(async () => {
    setStatus('connecting'); setError(null)
    try {
      const { wallet, identityKey } = await connectDesktopWallet()
      setWallet(wallet); setIdentityKey(identityKey); setSource('desktop'); setStatus('connected')
    } catch (e) {
      setError(errorMessage(e)); setStatus('choosing')   // no desktop wallet -> show modal with the reason
    }
  }, [])

  const connectMobile = useCallback(async () => {
    setStatus('pairing'); setError(null)
    try {
      await relay.createSession()   // ConnectWallet shows its QR
    } catch (e) {
      setError(errorMessage(e)); setStatus('choosing')   // relay unavailable -> back to the choice modal
    }
  }, [relay])

  const cancel = useCallback(() => { relay.cancelSession?.(); setError(null); setStatus('disconnected') }, [relay])

  // bridge: when the relay session ends (phone disconnected, session expired or cancelled),
  // drop the wallet adopted from it. Adjusted during render, not in an effect; a desktop
  // wallet is never dropped.
  const relayWallet = relay.session?.status === 'connected' ? relay.wallet : null
  if (source === 'relay' && relayWallet == null) {
    setWallet(null); setIdentityKey(null); setSource(null); setStatus('disconnected')
  }
  // when the relay session connects, adopt its wallet
  useEffect(() => {
    if (relayWallet == null || wallet != null) return
    const w = relayWallet as unknown as WalletInterface
    let current = true   // a key arriving after the session or wallet changed must not adopt
    w.getPublicKey({ identityKey: true }).then(({ publicKey }) => {
      if (current) { setWallet(w); setIdentityKey(publicKey); setSource('relay'); setStatus('connected') }
    }).catch(() => {})
    return () => { current = false }
  }, [relayWallet, wallet])

  return <WalletCtx.Provider value={{ wallet, identityKey, connected: wallet !== null, status, error, connect, connectMobile, cancel }}>{children}</WalletCtx.Provider>
}
`

const BSV_CSS = `/* Shared dark theme for the scaffolded BSV pages — accent #2196F3.
   Imported once by WalletProviders; delete or restyle freely. */
:root {
  --bsv-accent: #2196F3;
  --bsv-ink: #06121f;
  --bsv-bg: #0b0e13;
  --bsv-surface: #0f151c;
  --bsv-surface-deep: #05070a;
  --bsv-border: #2c3540;
  --bsv-border-soft: #243441;
  --bsv-text: #cdd4de;
  --bsv-strong: #e8edf4;
  --bsv-muted: #7b8694;
  --bsv-green: #7fd6a0;
  --bsv-err: #e06a5a;
  --bsv-mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
}
body { margin: 0; display: block; background: var(--bsv-bg); color: var(--bsv-text); font: 14px/1.5 system-ui, -apple-system, sans-serif; }
.bsv-page { max-width: 680px; margin: 0 auto; padding: 56px 24px 96px; }
.bsv-page h1 { margin: 0 0 8px; font: 600 26px/1.15 system-ui; color: var(--bsv-strong); }
.bsv-page > p { margin: 0 0 22px; color: var(--bsv-muted); }
.bsv-back { display: inline-block; margin-bottom: 22px; color: var(--bsv-muted); text-decoration: none; font-size: 13px; }
.bsv-back:hover { color: var(--bsv-text); }
code { font-family: var(--bsv-mono); color: var(--bsv-strong); }
.bsv-btn { height: 44px; padding: 0 20px; border: 0; border-radius: 7px; background: var(--bsv-accent); color: var(--bsv-ink); font: 600 14px/1 system-ui; cursor: pointer; }
.bsv-btn:hover { filter: brightness(1.07); }
.bsv-btn:disabled { opacity: .5; cursor: default; filter: none; }
.bsv-btn-ghost { height: 40px; padding: 0 16px; border: 1px solid var(--bsv-border); border-radius: 7px; background: transparent; color: #aab3bf; font: 500 13px/1 system-ui; cursor: pointer; }
.bsv-btn-ghost:hover { border-color: #3d4855; color: var(--bsv-text); }
.bsv-input { display: block; width: 100%; box-sizing: border-box; margin: 0 0 8px; padding: 10px 12px; background: var(--bsv-surface-deep); border: 1px solid var(--bsv-border); border-radius: 7px; color: var(--bsv-text); font: 14px/1.4 system-ui; }
.bsv-input:focus { outline: none; border-color: var(--bsv-accent); }
.bsv-connect { margin: 20px 0; }
.bsv-connect button { height: 44px; padding: 0 20px; border: 0; border-radius: 7px; background: var(--bsv-accent); color: var(--bsv-ink); font: 600 14px/1 system-ui; cursor: pointer; }
.bsv-connect button:hover { filter: brightness(1.07); }
.bsv-connect button:disabled { opacity: .5; cursor: default; filter: none; }
.bsv-connected { display: inline-block; margin: 20px 0; padding: 10px 14px; border: 1px solid #1d3d28; border-radius: 8px; background: #0f2418; color: var(--bsv-green); font: 500 13px/1.4 system-ui; }
.bsv-connected code { background: none; padding: 0; color: inherit; }
.bsv-page button + button, .bsv-page .bsv-btn { margin-top: 4px; }
.bsv-label { margin: 0 0 4px; font: 600 11px/1 system-ui; letter-spacing: .1em; text-transform: uppercase; color: var(--bsv-muted); }
.bsv-nav { margin-top: 28px; display: grid; gap: 9px; }
.bsv-nav a { display: flex; align-items: center; justify-content: space-between; padding: 14px 16px; border: 1px solid var(--bsv-border-soft); border-radius: 10px; background: var(--bsv-surface); color: var(--bsv-text); text-decoration: none; font: 500 14px/1 system-ui; }
.bsv-nav a:hover { border-color: var(--bsv-accent); background: rgba(33,150,243,.07); color: var(--bsv-strong); }
.bsv-log { margin: 20px 0 0; padding: 14px 16px 14px 36px; list-style: decimal; background: var(--bsv-surface-deep); border: 1px solid #1d242d; border-radius: 8px; font: 400 12.5px/1.9 var(--bsv-mono); color: #9aa6b2; }
.bsv-result { margin-top: 16px; padding: 14px 16px; background: var(--bsv-surface-deep); border: 1px solid #1d242d; border-radius: 8px; font: 400 12.5px/1.7 var(--bsv-mono); color: var(--bsv-text); white-space: pre-wrap; word-break: break-word; }
.bsv-err { margin-top: 14px; color: var(--bsv-err); font-size: 13px; }
.bsv-note { margin: 10px 0; padding: 10px 14px; border: 1px solid #4a3d1a; border-radius: 8px; background: #1f1a0c; color: #e8c872; font-size: 13px; }
.bsv-modal { position: fixed; inset: 0; background: rgba(4,6,9,.82); display: flex; align-items: center; justify-content: center; z-index: 50; padding: 20px; }
.bsv-modal-card { width: 100%; max-width: 380px; background: #0e141b; border: 1px solid var(--bsv-border-soft); border-radius: 14px; padding: 26px; text-align: center; box-shadow: 0 24px 70px rgba(0,0,0,.55); }
.bsv-modal-card h3 { margin: 0 0 16px; font: 600 17px/1.3 system-ui; color: var(--bsv-strong); }
.bsv-modal-card .bsv-btn, .bsv-modal-card .bsv-btn-ghost { display: block; width: 100%; margin-top: 9px; }
.bsv-modal-card a { display: inline-block; margin-top: 12px; color: var(--bsv-accent); font-size: 13px; }
.bsv-modal-card p { margin: 0 0 10px; color: var(--bsv-muted); font-size: 13px; }
.bsv-qr { display: flex; flex-direction: column; align-items: center; gap: 8px; color: var(--bsv-muted); font-size: 13px; }
.bsv-qr > button:first-child { padding: 0; border: 0; background: none; cursor: pointer; }
.bsv-modal-card img { width: 210px; height: 210px; margin-top: 6px; border-radius: 10px; background: #fff; padding: 8px; }
`

const PROVIDERS = `// Compose the wallet providers in the required order (relay above wallet).
import './bsv.css'
import type { ReactNode } from 'react'
import { WalletConnectionProvider } from './WalletConnectionContext.js'
import { WalletProvider } from './WalletContext.js'

export function WalletProviders ({ children }: { children: ReactNode }) {
  return (
    <WalletConnectionProvider>
      <WalletProvider>{children}</WalletProvider>
    </WalletConnectionProvider>
  )
}
`

// The recommended wallet, for desktop and phone; keep in step with the create-bsv-app docs.
export const WALLET_NAME = 'BSV Browser'
export const WALLET_URL = 'https://browser.bsvb.tech/'

// Without a generated server the relay must come from the user's own backend, so the modal says so.
function connectWallet(ctx: CapabilityContext): string {
  const backendNote = layoutHasRole(ctx.layout, 'server')
    ? ''
    : `
                <p>Mobile pairing needs your backend to run @bsv/wallet-relay at VITE_API_URL (see AGENTS.md).</p>`
  return `// Connect button + desktop-fail modal (mobile QR / install link). Built on useWallet + the relay session.
import { QRDisplay } from '@bsv/wallet-relay/react'
import { useWallet } from './useWallet.js'
import { useWalletConnection } from './useWalletConnection.js'

const WALLET_NAME = '${WALLET_NAME}'
const WALLET_URL = '${WALLET_URL}'

export function ConnectWallet () {
  const { status, identityKey, error, connect, connectMobile, cancel } = useWallet()
  const relay = useWalletConnection()
  if (status === 'connected') {
    return <div className="bsv-connected">Connected: <code>{identityKey?.slice(0, 16)}…</code></div>
  }
  return (
    <div className="bsv-connect">
      <button onClick={() => { void connect() }} disabled={status !== 'disconnected'}>
        {status === 'connecting' ? 'Connecting…' : 'Connect wallet'}
      </button>
      {(status === 'choosing' || status === 'pairing') && (
        <div className="bsv-modal" role="dialog">
          <div className="bsv-modal-card">
            {status === 'choosing' && (
              <>
                <h3>Could not connect a wallet</h3>
                {error != null && <p className="bsv-err">{error}</p>}
                <button className="bsv-btn" onClick={() => { void connectMobile() }}>Connect with a mobile wallet</button>${backendNote}
                <a href={WALLET_URL} target="_blank" rel="noreferrer">Get {WALLET_NAME}</a>
              </>
            )}
            {status === 'pairing' && (
              <>
                <h3>Scan with your mobile wallet</h3>
                <p>In {WALLET_NAME}: Connections → Scan QR Code.</p>
                {/* Shows the session status; once the code expires it offers a new one. */}
                <QRDisplay
                  session={relay.session}
                  onRefresh={() => { void connectMobile() }}
                  className="bsv-qr"
                  loadingProps={{ className: 'bsv-qr', children: 'Generating code…' }}
                  qrProps={{ imageProps: { alt: 'Pairing QR' } }}
                  refreshButtonProps={{ className: 'bsv-btn' }}
                />
              </>
            )}
            <button className="bsv-btn-ghost" onClick={cancel}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  )
}
`
}

// Client files and React behaviour are described only when the layout writes the client.
const CLIENT_HOW = `- Connecting is a small state machine: it tries the desktop/extension wallet first; if that fails it opens a modal that shows the wallet's own error and offers to pair a mobile wallet over a relay (QR, with expiry and a refresh) or to get BSV Browser. The connected wallet lives in React context, reachable anywhere via \`useWallet()\`.`
const CLIENT_API = `- Every generated API call uses \`apiClient.ts\`: safe fixed-origin paths, no redirects or credentials, a 10-second whole-response deadline, 1 MiB request/response ceilings, validated unencoded lengths, and strict UTF-8 JSON. Production requires an explicit HTTPS \`VITE_API_URL\` (set it in the build environment or a \`.env.production\` file in the client); in new glued projects the generated \`vite.config.ts\` fails \`npm run build\` without it, and splits \`@bsv/sdk\` into its own chunk.`
const CLIENT_USAGE = `- \`config.ts\` (client) — \`API_BASE_URL\` (from \`VITE_API_URL\`, default \`http://localhost:3000\`); the server base every fetch helper targets.
- \`apiClient.ts\` (client) — the shared bounded, redirect-free client used by generated identity, login, and signed-request calls.
- \`serverIdentity.ts\` (client) — \`getServerIdentity()\` fetches + caches the server's identity key from \`GET /api/identity\`.
- \`walletAcquisition.ts\` (client) — \`connectDesktopWallet()\`.
- \`WalletConnectionContext.tsx\` / \`WalletContext.tsx\` / \`WalletProviders.tsx\` (client) — relay session + wallet state providers; consume them via \`useWallet()\` (\`useWallet.ts\`) and \`useWalletConnection()\` (\`useWalletConnection.ts\`), kept in their own files so React Fast Refresh works.
- \`ConnectWallet.tsx\` (client) — the connect button + desktop-fail modal.
- New projects (glue on): the client's \`src/main.tsx\` wraps \`<App/>\` in \`<WalletProviders>\`, and a generated \`Home.tsx\` hub links to each installed capability's page (shown before a wallet connects, with a note). With \`--no-glue\` / add mode: wrap your root in \`<WalletProviders>\` and build your own home.`
// Relay setup and SERVER_ORIGIN live in the server entry, so they are described only with a server.
const SERVER_RELAY = `- The **mobile/relay path needs a server**: the base server entry runs \`new WalletRelayService({ app, server, wallet: serverWallet, origin: SERVER_ORIGIN, relayUrl: RELAY_URL, allowLocalNetworkHttp: process.env.NODE_ENV !== 'production' })\` from \`@bsv/wallet-relay\`, which registers \`GET /api/session/:id\`, \`POST /api/request/:id\`, \`DELETE /api/session/:id\` and a \`/ws\` WebSocket upgrade on the raw HTTP server; the app's own \`GET /api/session\` (registered first) puts \`SERVER_ORIGIN\` in the QR, and the phone pairs over \`/ws\`.`
// The client half of the relay, described only when the layout writes the client.
const CLIENT_RELAY = `- The client (\`useWalletRelayClient\`, pointed at \`API_BASE_URL\`) creates that session and shows its QR.`
const SERVER_PAIRING = `- To pair a physical phone in development, use an HTTPS tunnel: run \`cloudflared tunnel --url http://localhost:3000\` (your server port), set \`SERVER_ORIGIN\` to the \`https://…trycloudflare.com\` URL it prints, and restart the server. In BSV Browser, scan from **Connections → Scan QR Code**.
- \`SERVER_ORIGIN=http://<your LAN IP>:<your server port>\` pairs only with wallets that enable local-network HTTP, which most released wallet builds currently do not (they reject it with "origin must be https://"). The server accepts HTTP only for \`localhost\` / \`*.localhost\` names and loopback or private-network IP addresses, and only outside production, where it passes \`allowLocalNetworkHttp\`. Public hosts need HTTPS.`
const CLIENT_PAIRING = `- While a phone pairs over the LAN, the browser keeps using localhost; \`useWalletRelayClient\` passes \`allowLocalNetworkHttp\` only in \`import.meta.env.DEV\`.`
const SERVER_ORIGIN_SHOWN = `- \`SERVER_ORIGIN\` is also the origin the wallet shows the user when they approve the connection, so in production set it to the app's public HTTPS origin users recognise; with separate app and API hosts the wallet shows the API host.`
// Without a server the client's relay pairing still targets API_BASE_URL, so the user's backend must serve it.
const BACKEND_RELAY = `- The **mobile/relay path needs your backend**: it must run \`new WalletRelayService({ app, server, wallet, origin, relayUrl })\` from \`@bsv/wallet-relay\` at \`API_BASE_URL\`, which registers \`GET /api/session/:id\`, \`POST /api/request/:id\`, \`DELETE /api/session/:id\` and a \`/ws\` WebSocket upgrade, plus its own \`GET /api/session\` (registered first) that puts the backend's public origin in the QR; the wallet shows that origin when the user approves. \`useWalletRelayClient\` (pointed at \`API_BASE_URL\`) creates a session and shows its QR; the phone pairs over \`/ws\`.`
// The client's relay poll notices a phone disconnect, so this is described only with a client.
const RELAY_DISCONNECT = `- When the phone disconnects, the app drops the relay wallet on the next relay poll, so it can lag by up to the connected poll interval (10 s by default; \`connectedPollInterval\` on \`useWalletRelayClient\` shortens it). A desktop wallet is unaffected.`
// Proof notes for every layout.
const PROOF_HOW = `- The proof primitive (\`auth.ts\`) uses the wallet to sign a message bound to \`{ counterparty, action, body? }\` and verifies it server-side (BRC-103). That's identity (and request auth) without passwords or shared secrets.`
// How the client accepts the published key, described only when the layout writes the client.
const CLIENT_IDENTITY = `\`getServerIdentity()\` accepts that key under the configured API origin's HTTPS/local-development authority. This is convenient endpoint trust, not an independent identity proof. Pin the expected key through the login/signed-request hooks when continuity must survive DNS, certificate, proxy, or deployment changes.`
function identityHow(host: string, client: boolean): string {
  const published = `- ${host} its own identity key at \`GET /api/identity\``
  return client ? `${published}; ${CLIENT_IDENTITY}` : `${published}.`
}
const SHARED_USAGE = `- \`auth.ts\` (shared) — \`createAuthProof(wallet, { counterparty, action, body? })\` and \`verifyAuthProof(serverWallet, proof, { action, body? }, consumeNonce)\`.`

function agentsSection(ctx: CapabilityContext): string {
  const client = layoutHasRole(ctx.layout, 'client')
  const server = layoutHasRole(ctx.layout, 'server')
  const how = sectionLines(
    client && CLIENT_HOW,
    server && SERVER_RELAY,
    server && client && CLIENT_RELAY,
    !server && BACKEND_RELAY,
    server && SERVER_PAIRING,
    server && client && CLIENT_PAIRING,
    client && RELAY_DISCONNECT,
    server && SERVER_ORIGIN_SHOWN,
    PROOF_HOW,
    identityHow(server ? 'The server publishes' : 'Your backend publishes', client),
    client && CLIENT_API
  )
  return `## wallet-connect (base)

Connect any BRC-100 wallet — desktop (\`@bsv/sdk\` \`WalletClient('auto')\`) or mobile/relay (\`@bsv/wallet-relay\`) — use it app-wide, and sign/verify the \`@bsv/auth\` proofs that \`wallet-login\` and \`signed-requests\` build on.

### How it works
${how}

### How it's used
${sectionLines(SHARED_USAGE, client && CLIENT_USAGE)}

### Future integrations
- Persist the connection across reloads (re-probe the desktop wallet / restore the relay session on load).
- Reuse the proof primitive for any action beyond login — bind a proof to any \`{ action, body }\` (that's exactly what \`signed-requests\` does).
- Layer identity certificates (BRC-52/103) on top of the raw identity key when you need verified attributes, not just a public key.
`
}

export const walletConnect: Capability = {
  id: 'wallet-connect',
  title: 'Wallet connect (desktop + relay, app-wide context)',
  description:
    'Base: connect any BRC-100 wallet (desktop or mobile/relay) and use it across the app, plus the @bsv/auth proof primitive.',
  roles: ['shared', 'client', 'server'],
  defaultSelected: true,
  files: ctx => ({
    shared: [{ path: 'auth.ts', content: AUTH_UTIL }],
    client: [
      { path: 'walletAcquisition.ts', content: ACQUISITION },
      { path: 'apiClient.ts', content: API_CLIENT },
      { path: 'serverIdentity.ts', content: SERVER_IDENTITY },
      { path: 'WalletConnectionContext.tsx', content: RELAY_CONTEXT },
      { path: 'useWalletConnection.ts', content: USE_RELAY },
      { path: 'WalletContext.tsx', content: WALLET_CONTEXT },
      { path: 'useWallet.ts', content: USE_WALLET },
      { path: 'WalletProviders.tsx', content: PROVIDERS },
      { path: 'ConnectWallet.tsx', content: connectWallet(ctx) },
      { path: 'config.ts', content: clientConfig(ctx) },
      { path: 'bsv.css', content: BSV_CSS }
    ],
    server: [{ path: 'nonceStore.ts', content: NONCE_STORE }]
  }),
  baseEdits: ({ builder, ctx }: { builder: BaseBuilder; ctx: CapabilityContext }) => {
    builder.main.imports.push(
      `import { WalletProviders } from '${bsvImport(ctx, 'WalletProviders')}'`
    )
    builder.main.wraps.push({ open: '<WalletProviders>', close: '</WalletProviders>' })
    // Server side of the relay: one service registers REST /api/session(+/:id, /request/:id) and the /ws upgrade.
    builder.server.imports.push("import { WalletRelayService } from '@bsv/wallet-relay'")
    builder.server.config.push({
      import: `import { SERVER_ORIGIN, RELAY_URL } from '${bsvImport(ctx, 'config.js')}'`,
      inline: SERVER_ORIGIN_CONFIG
    })
    builder.server.setup.push(
      "// QR pairing session. Registered before the relay so it replaces the relay's built-in",
      "// GET /api/session, which would embed the browser's Origin (localhost) where a phone can't reach it.",
      "app.get('/api/session', (_req, res) => {",
      "  res.setHeader('Cache-Control', 'no-store, max-age=0')",
      "  res.setHeader('Pragma', 'no-cache')",
      '  relay.createSession({ origin: SERVER_ORIGIN }).then(info => res.json(info)).catch((err: unknown) => {',
      "    const message = err instanceof Error ? err.message : 'Failed'",
      '    const code = (err as { code?: number }).code',
      "    res.status(code === 429 ? 429 : message.includes('allowedOrigins') ? 403 : 500).json({ error: message })",
      '  })',
      '})',
      '// Mobile-wallet pairing relay (QR). Plain HTTP/WS on a private-network IP is development-only,',
      '// matching the SERVER_ORIGIN check.',
      'const relay = new WalletRelayService({ app, server, wallet: serverWallet, origin: SERVER_ORIGIN, relayUrl: RELAY_URL,',
      "  allowLocalNetworkHttp: process.env.NODE_ENV !== 'production' })",
      'console.log(`wallet pairing: phones reach ${SERVER_ORIGIN} (relay ${RELAY_URL})` +',
      "  (process.env.NODE_ENV === 'production' ? '' : '; to pair a phone, set SERVER_ORIGIN to an HTTPS tunnel to this server (see AGENTS.md)'))"
    )
  },
  npmDependencies: () => ({
    shared: { '@bsv/auth': BSV_AUTH_RANGE, '@bsv/sdk': BSV_SDK_RANGE },
    client: {
      '@bsv/wallet-relay': WALLET_RELAY_RANGE,
      react: '>=18',
      'react-router-dom': '^7.0.0'
    },
    // Server-side WalletRelayService + its qrcode peer (ws ships with the relay).
    server: { '@bsv/wallet-relay': WALLET_RELAY_RANGE, qrcode: '^1.5.0' }
  }),
  agentsSection
}
