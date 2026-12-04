import { describe, expect, test, beforeEach, afterEach } from '@jest/globals'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript'
import {
  assembleBaseFile,
  assembleAndWrite,
  bsvImport,
  newBuilder,
  MAIN_TEMPLATE,
  APP_TEMPLATE,
  HOME_TEMPLATE,
  SERVER_TEMPLATE,
  VITE_CONFIG_TEMPLATE,
  serverConfig
} from '../base-app.js'
import { loadGenerated } from '../../__tests__/helpers/generated-module'

const CTX = {
  name: 'd',
  network: 'test' as const,
  bsvDir: 'src/bsv',
  stack: {},
  layout: 'monorepo' as const
}

describe('assembleBaseFile', () => {
  test('generated server configuration is syntactically valid', () => {
    const result = ts.transpileModule(serverConfig(CTX), {
      fileName: 'config.ts',
      reportDiagnostics: true,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext }
    })
    expect(
      (result.diagnostics ?? []).map(diagnostic =>
        ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')
      )
    ).toEqual([])
  })
  test('fills imports + wrap, removes empty markers', () => {
    const b = newBuilder()
    b.main.imports.push("import { WalletProviders } from './bsv/WalletProviders'")
    b.main.wraps.push({ open: '<WalletProviders>', close: '</WalletProviders>' })
    const out = assembleBaseFile(MAIN_TEMPLATE, b, CTX)
    expect(out).toContain("import { WalletProviders } from './bsv/WalletProviders'")
    expect(out).toContain('<WalletProviders>')
    expect(out).toContain('</WalletProviders>')
    expect(out).not.toContain('{{') // all markers consumed
  })
  test('empty builder removes all markers, leaving valid base', () => {
    const out = assembleBaseFile(MAIN_TEMPLATE, newBuilder(), CTX)
    expect(out).not.toContain('{{')
    expect(out).toContain('<App />')
  })
  test('wraps nest: opens in push order, closes reversed', () => {
    const b = newBuilder()
    b.main.wraps.push({ open: '<A>', close: '</A>' })
    b.main.wraps.push({ open: '<B>', close: '</B>' })
    const out = assembleBaseFile(MAIN_TEMPLATE, b, CTX)
    expect(out.indexOf('<A>')).toBeLessThan(out.indexOf('<B>')) // A outermost open
    expect(out.indexOf('</B>')).toBeLessThan(out.indexOf('</A>')) // B closes first
  })
  test('route descriptor renders named import and <Route> JSX', () => {
    const b = newBuilder()
    b.app.routes.push({ path: '/a', component: 'A', importPath: './bsv/A' })
    const out = assembleBaseFile(APP_TEMPLATE, b, CTX)
    expect(out).toContain("const A = lazy(async () => ({ default: (await import('./bsv/A')).A }))")
    expect(out).not.toContain("import { A } from './bsv/A'")
    expect(out).toContain('<Route path="/a" element={<A />} />')
  })
  test('default Home import resolves to ./bsv with the default bsvDir', () => {
    const out = assembleBaseFile(APP_TEMPLATE, newBuilder(), CTX)
    expect(out).toContain("import { Home } from './bsv/Home'")
  })
  test('non-default bsvDir rewrites the Home import path relative to src/', () => {
    const out = assembleBaseFile(APP_TEMPLATE, newBuilder(), { ...CTX, bsvDir: 'lib/bsv' })
    expect(out).toContain("import { Home } from '../lib/bsv/Home'")
    expect(out).not.toContain("'./bsv/Home'")
  })
})

// Run the generated config.ts against a given environment (with @bsv/sdk stubbed) and return its exports.
function loadServerConfig(env: Record<string, string>): Record<string, unknown> {
  const js = ts.transpileModule(serverConfig(CTX), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  }).outputText
  const sdk = {
    PrivateKey: {
      fromRandom: () => ({ toString: () => 'k' }),
      fromString: (s: string) => ({ toString: () => s })
    }
  }
  const exports: Record<string, unknown> = {}
  new Function('require', 'exports', 'process', js)(() => sdk, exports, { env })
  return exports
}

describe('generated server config: SERVER_ORIGIN', () => {
  test.each([
    ['http://192.168.1.205:3000', 'ws://192.168.1.205:3000'],
    ['http://10.0.0.7:3000/', 'ws://10.0.0.7:3000'],
    ['http://172.16.4.2:8080', 'ws://172.16.4.2:8080'],
    ['http://172.31.255.1:3000', 'ws://172.31.255.1:3000'],
    ['http://127.0.0.1:3000', 'ws://127.0.0.1:3000'],
    ['http://localhost:4000', 'ws://localhost:4000'],
    ['http://[fd12:3456::1]:3000', 'ws://[fd12:3456::1]:3000'],
    ['https://api.example.com', 'wss://api.example.com']
  ])('accepts %s and derives relay %s', (origin, relay) => {
    const cfg = loadServerConfig({ SERVER_ORIGIN: origin })
    expect(cfg.SERVER_ORIGIN).toBe(new URL(origin).origin)
    expect(cfg.RELAY_URL).toBe(relay)
  })
  test('the comment leads with an HTTPS tunnel and says LAN HTTP needs a wallet that allows it', () => {
    const source = serverConfig(CTX)
    expect(source).toContain('HTTPS tunnel')
    expect(source.indexOf('HTTPS tunnel')).toBeLessThan(source.indexOf('<your LAN IP>'))
    expect(source).toContain('most released wallet builds do not')
  })
  test('defaults to http://localhost:<PORT> with a matching ws relay', () => {
    expect(loadServerConfig({ PORT: '3100' })).toMatchObject({
      SERVER_ORIGIN: 'http://localhost:3100',
      RELAY_URL: 'ws://localhost:3100'
    })
  })
  test.each([
    'http://8.8.8.8:3000',
    'http://172.32.0.1:3000',
    'http://192.169.1.1:3000',
    'http://api.example.com',
    'http://phone.local:3000',
    'http://[2001:db8::1]:3000',
    'https://api.example.com/api',
    'https://api.example.com/?x=1',
    'https://api.example.com/#h',
    'https://user:pw@api.example.com',
    'ftp://192.168.1.205'
  ])('rejects %s', origin => {
    expect(() => loadServerConfig({ SERVER_ORIGIN: origin })).toThrow(/SERVER_ORIGIN/)
  })
  test('production requires SERVER_ORIGIN and HTTPS', () => {
    const prod = {
      NODE_ENV: 'production',
      SERVER_PRIVATE_KEY: 'k',
      CLIENT_ORIGIN: 'https://app.example.com'
    }
    expect(() => loadServerConfig(prod)).toThrow('SERVER_ORIGIN is required in production')
    expect(() => loadServerConfig({ ...prod, SERVER_ORIGIN: 'http://192.168.1.205:3000' })).toThrow(
      /SERVER_ORIGIN/
    )
    expect(loadServerConfig({ ...prod, SERVER_ORIGIN: 'https://api.example.com' })).toMatchObject({
      SERVER_ORIGIN: 'https://api.example.com',
      RELAY_URL: 'wss://api.example.com'
    })
  })
})

describe('bsvImport', () => {
  test("src/-prefixed bsvDir → './' relative path", () => {
    expect(bsvImport(CTX, 'WalletProviders')).toBe('./bsv/WalletProviders')
    expect(bsvImport({ ...CTX, bsvDir: 'src/helpers' }, 'Home')).toBe('./helpers/Home')
  })
  test("non-src bsvDir → '../' relative path", () => {
    expect(bsvImport({ ...CTX, bsvDir: 'lib/bsv' }, 'loginRoute.js')).toBe(
      '../lib/bsv/loginRoute.js'
    )
  })
})

describe('assembleAndWrite', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cba-base-'))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  const cap = (edit: (b: any) => void): any => ({
    id: 'm',
    roles: [],
    files: () => ({}),
    npmDependencies: () => ({}),
    agentsSection: () => '',
    baseEdits: ({ builder }: any) => edit(builder)
  })
  const ctx = {
    name: 'd',
    network: 'test' as const,
    bsvDir: 'src/bsv',
    stack: {},
    layout: 'monorepo' as const
  }

  test('writes main.tsx + App.tsx + Home to clientDir and index.ts + config to serverDir', () => {
    const caps = [
      cap((b: any) => {
        b.main.wraps.push({ open: '<W>', close: '</W>' })
        b.app.routes.push({ path: '/x', component: 'X', importPath: './bsv/X', label: 'X demo' })
        b.server.routes.push('app.get("/y", h)')
        b.server.setup.push('attachWs(server)')
      })
    ]
    const r = assembleAndWrite(caps, ctx, {
      clientDir: join(dir, 'client'),
      serverDir: join(dir, 'server')
    })
    const appTsx = readFileSync(join(dir, 'client/src/App.tsx'), 'utf8')
    expect(appTsx).toContain('<Route path="/x" element={<X />} />') // generated from the descriptor
    expect(appTsx).toContain(
      "const X = lazy(async () => ({ default: (await import('./bsv/X')).X }))"
    ) // lazy import generated too
    expect(appTsx).toContain('<Suspense fallback=')
    expect(appTsx).toContain("import { lazy, Suspense } from 'react'")
    const serverIndex = readFileSync(join(dir, 'server/src/index.ts'), 'utf8')
    expect(serverIndex).toContain('app.get("/y", h)')
    // baseline identity route so clients never hard-code the server's key
    expect(serverIndex).toContain("app.get('/api/identity'")
    expect(serverIndex).toContain('getPublicKey({ identityKey: true })')
    expect(serverIndex).toContain('cors({ origin: CLIENT_ORIGIN })')
    expect(serverIndex).toContain('CORS controls browser sharing only')
    // raw http server + setup slot so capabilities can attach a WS upgrade, then listen on it
    expect(serverIndex).toContain('const server = http.createServer(app)')
    expect(serverIndex).toContain('attachWs(server)')
    expect(serverIndex).toContain('server.listen(PORT')
    expect(serverIndex).not.toContain('app.listen(') // must listen on the http server, not app
    // generated Home hub links to each capability route by its label
    const home = readFileSync(join(dir, 'client/src/bsv/Home.tsx'), 'utf8')
    expect(home).toContain('<Link to="/x">X demo →</Link>')
    expect(home).toContain("import { Link } from 'react-router-dom'")
    // server config centralizes env reads
    const cfg = readFileSync(join(dir, 'server/src/bsv/config.ts'), 'utf8')
    expect(cfg).toContain('SERVER_PRIVATE_KEY')
    expect(cfg).toContain('CLIENT_ORIGIN')
    expect(cfg).toContain('SERVER_PRIVATE_KEY is required in production')
    expect(cfg).toContain('CLIENT_ORIGIN is required in production')
    expect(cfg).toContain('PORT must be an integer from 1 to 65535')
    expect(cfg).toContain('credential-free HTTPS')
    expect(r.client).toEqual(
      expect.arrayContaining(['src/main.tsx', 'src/App.tsx', 'src/bsv/Home.tsx', 'vite.config.ts'])
    )
    expect(r.server).toEqual(['src/index.ts', 'src/bsv/config.ts'])
  })

  test('multi-line insertions are indented to the marker column (main.tsx wrap, nested)', () => {
    const caps = [
      cap((b: any) => {
        b.main.imports.push("import { P } from './bsv/P'")
        b.main.wraps.push({ open: '<P>', close: '</P>' })
      })
    ]
    assembleAndWrite(caps, ctx, { clientDir: join(dir, 'client') })
    const mainTsx = readFileSync(join(dir, 'client/src/main.tsx'), 'utf8')
    // <P> at the marker's 4-space column, <App /> nested at 6, no column-0 ragged lines
    expect(mainTsx).toContain('    <P>\n      <App />\n    </P>')
    expect(mainTsx).not.toMatch(/^<App \/>/m)
  })

  test('empty home links render a friendly message and omit the unused Link import', () => {
    assembleAndWrite([], ctx, { clientDir: join(dir, 'client') })
    const home = readFileSync(join(dir, 'client/src/bsv/Home.tsx'), 'utf8')
    expect(home).toContain('No capability demos installed.')
    expect(home).not.toContain('import { Link }')
  })
})

describe('generated Home', () => {
  test('shows the demo links before a wallet connects, with a note on what needs one', () => {
    const b = newBuilder()
    b.app.routes.push({ path: '/x', component: 'X', importPath: './bsv/X', label: 'X demo' })
    const source = assembleBaseFile(HOME_TEMPLATE, b, CTX)
    const jsx = (type: unknown, props: Record<string, unknown>) => ({ type, props })
    const Home = loadGenerated(
      source,
      {
        'react/jsx-runtime': { jsx, jsxs: jsx },
        'react-router-dom': { Link: 'Link' },
        './ConnectWallet.js': { ConnectWallet: 'ConnectWallet' },
        './useWallet.js': { useWallet: () => ({ connected: false }) }
      },
      { jsx: true }
    ).Home as () => unknown
    const found: Array<{ type: unknown; props: Record<string, unknown> }> = []
    const walk = (n: unknown): void => {
      if (Array.isArray(n)) n.forEach(walk)
      else if (n !== null && typeof n === 'object') {
        const el = n as { type: unknown; props: Record<string, unknown> }
        found.push(el)
        walk(el.props.children)
      }
    }
    walk(Home())
    expect(found.some(e => e.type === 'Link' && e.props.to === '/x')).toBe(true)
    expect(JSON.stringify(found.map(e => e.props.children))).toContain(
      'connect a wallet to use them'
    )
  })
})

describe('generated server entry', () => {
  const source = assembleBaseFile(SERVER_TEMPLATE, newBuilder(), CTX)
  test('ends with a JSON error handler, after every route and the setup, before listen', () => {
    const handler = source.indexOf('app.use((err: unknown')
    expect(handler).toBeGreaterThan(source.indexOf("app.get('/api/identity'"))
    expect(handler).toBeLessThan(source.indexOf('server.listen('))
    const b = newBuilder()
    b.server.setup.push('attachWs(server)')
    const withSetup = assembleBaseFile(SERVER_TEMPLATE, b, CTX)
    expect(withSetup.indexOf('attachWs(server)')).toBeLessThan(
      withSetup.indexOf('app.use((err: unknown')
    )
  })
  test('the error handler answers JSON with the 4xx status, and a generic 500 otherwise', () => {
    const start = source.indexOf('app.use((err: unknown')
    const code = ts.transpileModule(source.slice(start, source.indexOf('\n})', start) + 3), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
    }).outputText
    let handler: (err: unknown, req: unknown, res: unknown, next: unknown) => void = () => {}
    new Function('app', code)({ use: (h: typeof handler) => (handler = h) })
    const call = (err: unknown) => {
      const sent: { status?: number; json?: unknown } = {}
      const res = {
        headersSent: false,
        status(c: number) {
          sent.status = c
          return res
        },
        json(v: unknown) {
          sent.json = v
          return res
        }
      }
      handler(err, {}, res, () => {})
      return sent
    }
    const parse = Object.assign(new Error('Unexpected token'), { status: 400 })
    expect(call(parse)).toEqual({ status: 400, json: { error: 'Unexpected token' } })
    expect(call(Object.assign(new Error('upstream down'), { status: 503 }))).toEqual({
      status: 500,
      json: { error: 'Internal server error' }
    })
    expect(call(new Error('/home/me/secret/path.ts exploded'))).toEqual({
      status: 500,
      json: { error: 'Internal server error' }
    })
  })
  test('uses BSV_NETWORK from config: the startup line names the network', () => {
    expect(source).toMatch(/import \{[^}]*BSV_NETWORK[^}]*\} from '\.\/bsv\/config\.js'/)
    expect(source).toContain('BSV_NETWORK')
    expect(source.match(/BSV_NETWORK/g)?.length).toBeGreaterThan(1)
  })
})

describe('generated vite.config.ts', () => {
  const env: Record<string, string> = {}
  const load = () => {
    const code = ts.transpileModule(VITE_CONFIG_TEMPLATE, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
    }).outputText
    const exports: Record<string, unknown> = {}
    const modules: Record<string, unknown> = {
      vite: { defineConfig: (c: unknown) => c, loadEnv: () => ({ ...env }) },
      '@vitejs/plugin-react': { __esModule: true, default: () => 'react-plugin' }
    }
    new Function('require', 'exports', code)((id: string) => modules[id], exports)
    return exports.default as (o: { command: string; mode: string }) => {
      plugins: unknown[]
      build: {
        rolldownOptions: {
          output: { codeSplitting: { groups: Array<{ name: string; test: RegExp }> } }
        }
      }
    }
  }
  afterEach(() => {
    for (const k of Object.keys(env)) delete env[k]
  })
  test('a production build without VITE_API_URL fails with a message that names it', () => {
    expect(() => load()({ command: 'build', mode: 'production' })).toThrow('VITE_API_URL')
    env.VITE_API_URL = ''
    expect(() => load()({ command: 'build', mode: 'production' })).toThrow('VITE_API_URL')
  })
  test('a production build with VITE_API_URL, and the dev server without it, go ahead', () => {
    expect(() => load()({ command: 'serve', mode: 'development' })).not.toThrow()
    env.VITE_API_URL = 'https://api.example.com'
    expect(load()({ command: 'build', mode: 'production' }).plugins).toEqual(['react-plugin'])
  })
  test('puts @bsv/sdk in its own chunk', () => {
    const [group] = load()({ command: 'serve', mode: 'development' }).build.rolldownOptions.output
      .codeSplitting.groups
    expect(group.name).toBe('bsv-sdk')
    expect(group.test.test('/app/node_modules/@bsv/sdk/dist/esm/mod.js')).toBe(true)
    expect(group.test.test('C:\\app\\node_modules\\@bsv\\sdk\\dist\\esm\\mod.js')).toBe(true)
    expect(group.test.test('/app/node_modules/@bsv/wallet-relay/dist/index.js')).toBe(false)
  })
})
