import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Capability, CapabilityContext, BaseBuilder, RouteDef } from '../types.js'

/** Base files capabilities wire into, relative to their target root. */
export const BASE_FILES = {
  main: 'src/main.tsx',
  app: 'src/App.tsx',
  viteConfig: 'vite.config.ts',
  server: 'src/index.ts'
} as const

export function newBuilder(): BaseBuilder {
  return {
    main: { imports: [], wraps: [] },
    app: { imports: [], routes: [] },
    server: { imports: [], config: [], routes: [], setup: [] }
  }
}

// Relative import specifier from a base file (at `<target>/src/`) to a glue file
// under `ctx.bsvDir`. Default bsvDir 'src/bsv' → './bsv/<name>'; e.g. 'lib/bsv' → '../lib/bsv/<name>'.
export function bsvImport(ctx: CapabilityContext, name: string): string {
  const rel = ctx.bsvDir.startsWith('src/')
    ? './' + ctx.bsvDir.slice('src/'.length)
    : '../' + ctx.bsvDir
  return `${rel}/${name}`
}

export const MAIN_TEMPLATE = `import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
/*{{main.imports}}*/

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/*{{main.app}}*/}
  </StrictMode>
)
`

// Demo pages load on demand (React.lazy), so the first page does not carry every demo's code.
export const APP_TEMPLATE = `import { lazy, Suspense } from 'react'
import { BrowserRouter, Routes, Route } from 'react-router-dom'
import { Home } from './bsv/Home'
/*{{app.imports}}*/

export default function App () {
  return (
    <BrowserRouter>
      <Suspense fallback={<main className="bsv-page"><p>Loading…</p></main>}>
        <Routes>
          <Route path="/" element={<Home />} />
          {/*{{app.routes}}*/}
        </Routes>
      </Suspense>
    </BrowserRouter>
  )
}
`

// Replaces create-vite's vite.config.ts in new glued projects: same React plugin, plus a production-build check
// for VITE_API_URL and @bsv/sdk in its own chunk.
export const VITE_CONFIG_TEMPLATE = `import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig(({ command, mode }) => {
  // A production build bakes in the API's URL. Fail here rather than ship a page with no server to call.
  if (command === 'build' && mode === 'production' && (loadEnv(mode, process.cwd(), 'VITE_').VITE_API_URL ?? '') === '') {
    throw new Error("VITE_API_URL is required for a production build: set it to your API's HTTPS URL, e.g. VITE_API_URL=https://api.example.com npm run build")
  }
  return {
    plugins: [react()],
    build: {
      rolldownOptions: {
        output: {
          // @bsv/sdk changes less often than the app, so in its own chunk browsers keep it cached.
          // "." matches either path separator.
          codeSplitting: { groups: [{ name: 'bsv-sdk', test: /node_modules.@bsv.sdk./ }] }
        }
      }
    }
  }
})
`

export const SERVER_TEMPLATE = `import http from 'node:http'
import express from 'express'
import cors from 'cors'
import { ProtoWallet, PrivateKey } from '@bsv/sdk'
import { SERVER_PRIVATE_KEY, PORT, CLIENT_ORIGIN, BSV_NETWORK } from './bsv/config.js'
/*{{server.imports}}*/

const app = express()
// CORS controls browser sharing only; it is not authentication or authorization.
app.use(cors({ origin: CLIENT_ORIGIN }))
app.use(express.json({ limit: '64kb', strict: true }))

// Verify-only server wallet: it signs but can't hold coins. To receive payments, use a wallet with storage on
// BSV_NETWORK's chain: wallet-toolbox's Setup (see AGENTS.md), or for remote storage on test or main,
// makeWallet(BSV_NETWORK, storageUrl, SERVER_PRIVATE_KEY) from @bsv/wallet-helper.
// All config (incl. SERVER_PRIVATE_KEY) lives in bsv/config.ts.
const serverWallet = new ProtoWallet(PrivateKey.fromString(SERVER_PRIVATE_KEY))

app.get('/health', (_req, res) => { res.json({ status: 'ok' }) })

// The server's identity public key. Auto-discovery trusts the configured endpoint/TLS
// authority. Pin an independently validated key when deployment continuity matters.
app.get('/api/identity', async (_req, res) => {
  const { publicKey } = await serverWallet.getPublicKey({ identityKey: true })
  res.json({ identityKey: publicKey })
})
/*{{server.routes}}*/

// Raw HTTP server so capabilities can attach WebSocket upgrades (e.g. the wallet relay).
const server = http.createServer(app)
/*{{server.setup}}*/

// Last: errors answer JSON, never Express's HTML page with a stack trace. Client errors (4xx, such as a
// malformed JSON body) keep their status and message; anything else is logged and answered with a plain 500.
app.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (res.headersSent) { next(err); return }
  const status = typeof err === 'object' && err !== null && 'status' in err ? err.status : undefined
  if (typeof status === 'number' && status >= 400 && status < 500) {
    res.status(status).json({ error: err instanceof Error ? err.message : 'Bad request' })
    return
  }
  console.error(err)
  res.status(500).json({ error: 'Internal server error' })
})

server.listen(PORT, () => { console.log(\`server on http://localhost:\${PORT} (BSV network: \${BSV_NETWORK})\`) })
`

// SERVER_ORIGIN + RELAY_URL with their checks. Shared verbatim by the generated bsv/config.ts and
// the manual (add-mode / --no-glue) server wiring snippet, which never gets that file.
export const SERVER_ORIGIN_CONFIG = String.raw`// Plain HTTP/WS only for development on loopback or a private-network IP literal — the
// hosts @bsv/wallet-relay accepts: localhost, 127/8, [::1], 10/8, 172.16/12, 192.168/16, fc00::/7.
function isLocalDevelopmentHost (host: string): boolean {
  if (host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || /^\[f[cd][0-9a-f]{2}:/.test(host)) return true
  const ipv4 = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host)
  if (ipv4 == null) return false
  const a = Number(ipv4[1])
  const b = Number(ipv4[2])
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
}

// The address a phone uses to reach this server: embedded in the wallet pairing QR, and the
// relay WebSocket URL is derived from it. To pair a phone in development, set it to an HTTPS tunnel
// URL (e.g. cloudflared). http://<your LAN IP>:<PORT> is accepted in development but pairs only with
// wallets that enable local-network HTTP, which most released wallet builds do not. Public hosts and
// production require HTTPS.
const configuredServerOrigin = process.env.SERVER_ORIGIN
if (process.env.NODE_ENV === 'production' && configuredServerOrigin == null) {
  throw new Error('SERVER_ORIGIN is required in production')
}
const parsedServerOrigin = new URL(configuredServerOrigin ?? 'http://localhost:' + (process.env.PORT ?? '3000'))
const localServer = parsedServerOrigin.protocol === 'http:' && process.env.NODE_ENV !== 'production' &&
  isLocalDevelopmentHost(parsedServerOrigin.hostname)
if ((parsedServerOrigin.protocol !== 'https:' && !localServer) || parsedServerOrigin.username !== '' ||
    parsedServerOrigin.password !== '' || parsedServerOrigin.pathname !== '/' ||
    parsedServerOrigin.search !== '' || parsedServerOrigin.hash !== '') {
  throw new Error('SERVER_ORIGIN must be a credential-free HTTPS origin (HTTP only on a loopback or private-network IP in development)')
}
const SERVER_ORIGIN = parsedServerOrigin.origin
const RELAY_URL = SERVER_ORIGIN.replace(/^http/, 'ws')
`

// Baseline server config — every env the server reads, in one place.
export function serverConfig(ctx: CapabilityContext): string {
  return `// Centralized server configuration, read from the environment.
import { PrivateKey } from '@bsv/sdk'

// Server wallet key. Set SERVER_PRIVATE_KEY for a stable identity; a random key is
// used as a dev fallback (the server's identity then changes on every restart).
const configuredServerKey = process.env.SERVER_PRIVATE_KEY
if (process.env.NODE_ENV === 'production' && configuredServerKey == null) {
  throw new Error('SERVER_PRIVATE_KEY is required in production')
}
const parsedServerKey = configuredServerKey == null
  ? PrivateKey.fromRandom()
  : PrivateKey.fromString(configuredServerKey)
if (configuredServerKey != null && parsedServerKey.toString() !== configuredServerKey) {
  throw new Error('SERVER_PRIVATE_KEY must use its canonical encoding')
}
export const SERVER_PRIVATE_KEY = parsedServerKey.toString()

const portText = process.env.PORT ?? '3000'
if (!/^(?:[1-9]\\d{0,4})$/.test(portText)) throw new Error('PORT must be an integer from 1 to 65535')
export const PORT = Number(portText)
if (PORT > 65535) throw new Error('PORT must be an integer from 1 to 65535')

// Browser origin allowed by CORS — your client's dev URL by default. CORS is not auth.
const configuredClientOrigin = process.env.CLIENT_ORIGIN
if (process.env.NODE_ENV === 'production' && configuredClientOrigin == null) {
  throw new Error('CLIENT_ORIGIN is required in production')
}
const parsedClientOrigin = new URL(configuredClientOrigin ?? 'http://localhost:5173')
const localClient = parsedClientOrigin.protocol === 'http:' &&
  (parsedClientOrigin.hostname === 'localhost' || parsedClientOrigin.hostname === '127.0.0.1' || parsedClientOrigin.hostname === '[::1]')
if ((parsedClientOrigin.protocol !== 'https:' && !localClient) || parsedClientOrigin.username !== '' ||
    parsedClientOrigin.password !== '' || parsedClientOrigin.pathname !== '/' ||
    parsedClientOrigin.search !== '' || parsedClientOrigin.hash !== '') {
  throw new Error('CLIENT_ORIGIN must be credential-free HTTPS (or exact HTTP localhost development) origin')
}
export const CLIENT_ORIGIN = parsedClientOrigin.origin

${SERVER_ORIGIN_CONFIG}export { SERVER_ORIGIN, RELAY_URL }

const configuredNetwork = process.env.BSV_NETWORK ?? '${ctx.network}'
if (configuredNetwork !== 'main' && configuredNetwork !== 'test' && configuredNetwork !== 'ttn') {
  throw new Error('BSV_NETWORK must be main, test, or ttn')
}
export const BSV_NETWORK = configuredNetwork
`
}

// Default home: connect a wallet and link out to each installed capability's demo page (shown before connecting too).
export const HOME_TEMPLATE = `import { ConnectWallet } from './ConnectWallet.js'
import { useWallet } from './useWallet.js'
/*{{home.imports}}*/

export function Home () {
  const { connected } = useWallet()
  return (
    <main className="bsv-page">
      <h1>BSV app</h1>
      <p>Connect a wallet to get started, then try the installed demos.</p>
      <ConnectWallet />
      <nav className="bsv-nav">
        <h2 className="bsv-label">Demos</h2>
        {!connected && <p className="bsv-note">Most demos sign or send with your wallet: connect a wallet to use them.</p>}
        {/*{{home.links}}*/}
      </nav>
    </main>
  )
}
`

// Build the wrapped-app JSX: opens in push order, <App />, closes reversed — each
// nesting level indented +2 (the marker's own column is added on top by assembleBaseFile).
function wrappedApp(wraps: Array<{ open: string; close: string }>): string {
  if (wraps.length === 0) return '<App />'
  const lines: string[] = []
  wraps.forEach((w, i) => lines.push('  '.repeat(i) + w.open))
  lines.push('  '.repeat(wraps.length) + '<App />')
  for (let i = wraps.length - 1; i >= 0; i--) lines.push('  '.repeat(i) + wraps[i].close)
  return lines.join('\n')
}

// Render route descriptors → named imports + <Route> JSX (scaffolder owns the JSX).
export function routeImports(routes: RouteDef[]): string {
  return routes.map(r => `import { ${r.component} } from '${r.importPath}'`).join('\n')
}

// The same pages as React.lazy components, for the generated App.tsx.
function lazyRouteImports(routes: RouteDef[]): string {
  return routes
    .map(
      r =>
        `const ${r.component} = lazy(async () => ({ default: (await import('${r.importPath}')).${r.component} }))`
    )
    .join('\n')
}

export function routeJsx(routes: RouteDef[]): string {
  return routes.map(r => `<Route path="${r.path}" element={<${r.component} />} />`).join('\n')
}

// Home demo-hub links, one per capability route (label falls back to the path).
function homeLinks(routes: RouteDef[]): string {
  if (routes.length === 0) return '<p>No capability demos installed.</p>'
  return routes.map(r => `<Link to="${r.path}">${r.label ?? r.path} →</Link>`).join('\n')
}

export function assembleBaseFile(template: string, b: BaseBuilder, ctx: CapabilityContext): string {
  let out = template
  // Replace each marker, indenting every line after the first to the marker's own
  // column so multi-line insertions (wraps, routes, links) stay aligned.
  const sub = (marker: string, value: string): void => {
    let idx = out.indexOf(marker)
    while (idx !== -1) {
      const lineStart = out.lastIndexOf('\n', idx) + 1
      const indent = out.slice(lineStart, idx)
      const indented = /^[ \t]*$/.test(indent) ? value.split('\n').join('\n' + indent) : value
      out = out.slice(0, idx) + indented + out.slice(idx + marker.length)
      idx = out.indexOf(marker, idx + indented.length)
    }
  }
  // app imports = explicit imports + one generated import per route descriptor
  const appImports = [...b.app.imports, lazyRouteImports(b.app.routes)]
    .filter(s => s.length > 0)
    .join('\n')
  // Generated base files (Home, server entry) live at <target>/src/ but import glue from bsvDir.
  sub("'./bsv/Home'", `'${bsvImport(ctx, 'Home')}'`)
  sub("'./bsv/config.js'", `'${bsvImport(ctx, 'config.js')}'`)
  sub('/*{{main.imports}}*/', b.main.imports.join('\n'))
  sub('{/*{{main.app}}*/}', wrappedApp(b.main.wraps))
  sub('/*{{app.imports}}*/', appImports)
  sub('{/*{{app.routes}}*/}', routeJsx(b.app.routes))
  sub(
    '/*{{server.imports}}*/',
    [...b.server.imports, ...b.server.config.map(c => c.import)].join('\n')
  )
  sub('/*{{server.routes}}*/', b.server.routes.join('\n'))
  sub('/*{{server.setup}}*/', b.server.setup.join('\n'))
  sub(
    '/*{{home.imports}}*/',
    b.app.routes.length > 0 ? "import { Link } from 'react-router-dom'" : ''
  )
  sub('{/*{{home.links}}*/}', homeLinks(b.app.routes))
  return out
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n') // drop trailing whitespace left by removed markers
    .replace(/\n{3,}/g, '\n\n') // collapse blank-line runs
}

export function assembleAndWrite(
  caps: Capability[],
  ctx: CapabilityContext,
  dirs: { clientDir?: string; serverDir?: string }
): { client: string[]; server: string[] } {
  const builder = newBuilder()
  for (const cap of caps) cap.baseEdits?.({ builder, ctx })
  const result: { client: string[]; server: string[] } = { client: [], server: [] }
  const write = (dir: string, rel: string, content: string, bucket: string[]): void => {
    const abs = join(dir, rel)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, content)
    bucket.push(rel)
  }
  if (dirs.clientDir != null) {
    write(
      dirs.clientDir,
      BASE_FILES.main,
      assembleBaseFile(MAIN_TEMPLATE, builder, ctx),
      result.client
    )
    write(
      dirs.clientDir,
      BASE_FILES.app,
      assembleBaseFile(APP_TEMPLATE, builder, ctx),
      result.client
    )
    write(
      dirs.clientDir,
      `${ctx.bsvDir}/Home.tsx`,
      assembleBaseFile(HOME_TEMPLATE, builder, ctx),
      result.client
    )
    write(dirs.clientDir, BASE_FILES.viteConfig, VITE_CONFIG_TEMPLATE, result.client)
  }
  if (dirs.serverDir != null) {
    write(
      dirs.serverDir,
      BASE_FILES.server,
      assembleBaseFile(SERVER_TEMPLATE, builder, ctx),
      result.server
    )
    write(dirs.serverDir, `${ctx.bsvDir}/config.ts`, serverConfig(ctx), result.server)
  }
  return result
}
