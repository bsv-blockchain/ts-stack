import { describe, expect, test } from '@jest/globals'
import { walletLogin } from '../wallet-login'
import { newBuilder } from '../../scaffold/base-app'
import { loadGenerated } from '../../__tests__/helpers/generated-module'
import { renderPage, walk } from '../../__tests__/helpers/render-page'

const ctx = {
  name: 'd',
  network: 'test' as const,
  bsvDir: 'src/bsv',
  stack: {},
  layout: 'monorepo' as const
}

describe('wallet-login', () => {
  test('requires wallet-connect; roles client + server', () => {
    expect(walletLogin.requires).toEqual(['wallet-connect'])
    expect(walletLogin.glue).toBeUndefined()
    expect(walletLogin.defaultSelected).toBeUndefined()
    expect(walletLogin.roles).toEqual(['client', 'server'])
  })
  test('client files include WalletLogin.tsx and useWalletLogin.tsx', () => {
    const client = walletLogin.files(ctx).client ?? []
    const paths = client.map(f => f.path)
    expect(paths).toContain('WalletLogin.tsx')
    expect(paths).toContain('useWalletLogin.tsx')
  })
  test('client hook uses useWallet + the shared auth helper, action login', () => {
    const client = walletLogin.files(ctx).client ?? []
    const hook = client.find(f => f.path === 'useWalletLogin.tsx')
    expect(hook?.content).toContain('useWallet')
    expect(hook?.content).toContain('createAuthProof')
    expect(hook?.content).toContain("'login'")
    expect(hook?.content).toContain('apiFetch')
    expect(hook?.content).toContain('readIdentityKeyResponse')
  })
  test('login callback re-binds when the connected identity changes', () => {
    const hook = (walletLogin.files(ctx).client ?? []).find(f => f.path === 'useWalletLogin.tsx')
    expect(hook?.content).toMatch(/\}, \[wallet, identityKey, [^\]]*\]\)/)
  })
  test('counterparty is auto-resolved (no hard-coded SERVER_IDENTITY_KEY placeholder)', () => {
    const client = walletLogin.files(ctx).client ?? []
    const page = client.find(f => f.path === 'WalletLogin.tsx')
    const hook = client.find(f => f.path === 'useWalletLogin.tsx')
    expect(page?.content).toContain('getServerIdentity')
    expect(page?.content).not.toContain("SERVER_IDENTITY_KEY = ''")
    expect(hook?.content).toContain('getServerIdentity')
    expect(hook?.content).toContain('serverIdentityKey?: string') // now optional
    expect(hook?.content).toContain('requireIdentityKey')
  })
  test('server route verifies via the shared auth helper', () => {
    const server = walletLogin.files(ctx).server ?? []
    const route = server.find(f => f.path === 'loginRoute.ts')
    expect(route?.content).toContain('verifyAuthProof')
    expect(route?.content).toContain("action: 'login'")
    expect(route?.content).toContain("json({ error: 'invalid proof' })")
    expect(route?.content).not.toContain('result.error')
  })
  test('server route answers a missing or non-object body with a 400 JSON error', async () => {
    const route = (walletLogin.files(ctx).server ?? []).find(f => f.path === 'loginRoute.ts')
    const verified: unknown[] = []
    const { loginRoute } = loadGenerated(route?.content ?? '', {
      './auth.js': {
        verifyAuthProof: async (_w: unknown, proof: { nonce: string }) => {
          verified.push(proof)
          return { valid: proof.nonce === 'ok', identityKey: '02ab' }
        }
      },
      './nonceStore.js': { consumeNonce: () => true }
    }) as { loginRoute: (w: unknown) => (req: unknown, res: unknown) => Promise<void> }
    const send = async (body: unknown) => {
      const out: { status: number; json?: unknown } = { status: 200 }
      const res = {
        status(code: number) {
          out.status = code
          return res
        },
        json(value: unknown) {
          out.json = value
          return res
        }
      }
      await loginRoute({})({ body }, res)
      return out
    }
    for (const body of [undefined, null, 'proof'])
      expect(await send(body)).toEqual({ status: 400, json: { error: expect.any(String) } })
    expect(verified).toEqual([])
    expect(await send({ nonce: 'ok' })).toEqual({ status: 200, json: { identityKey: '02ab' } })
  })

  test('wallet-login adds a WalletLogin page + route descriptor + server route via baseEdits', () => {
    expect((walletLogin.files(ctx).client ?? []).map(f => f.path)).toContain('WalletLogin.tsx')
    const b = newBuilder()
    walletLogin.baseEdits?.({ builder: b, ctx })
    expect(b.app.routes).toContainEqual({
      path: '/login',
      component: 'WalletLogin',
      importPath: './bsv/WalletLogin',
      label: 'Wallet login'
    })
    expect(b.server.routes.join()).toContain('/api/login')
    expect(b.server.imports.join()).toContain('loginRoute')
  })
  test('login page renders a removable step-by-step activity log', () => {
    const page = (walletLogin.files(ctx).client ?? []).find(f => f.path === 'WalletLogin.tsx')
    expect(page?.content).toContain('demo activity log (safe to delete)')
    expect(page?.content).toContain('Signing a login proof')
    expect(page?.content).toContain('the server trusts this identity')
  })
  test('outside a React Router the back link is a plain anchor, not a Link that would throw', () => {
    const page = (walletLogin.files(ctx).client ?? []).find(f => f.path === 'WalletLogin.tsx')
    const modules = {
      './ConnectWallet.js': { ConnectWallet: 'ConnectWallet' },
      './useWallet.js': {
        useWallet: () => ({ wallet: null, connected: false, identityKey: null })
      },
      './auth.js': {},
      './serverIdentity.js': {},
      './apiClient.js': {}
    }
    const render = (inRouter: boolean) =>
      walk(renderPage(page?.content ?? '', 'WalletLogin', modules, inRouter))
    const outside = render(false)
    expect(outside.map(e => e.type)).not.toContain('Link')
    expect(outside.some(e => e.type === 'a' && e.props.href === '/')).toBe(true)
    expect(render(true).map(e => e.type)).toContain('Link')
  })
  test("agentsSection has the How it works / How it's used / Future integrations structure + JWT session sketch", () => {
    const md = walletLogin.agentsSection(ctx)
    expect(md).toContain('### How it works')
    expect(md).toContain("### How it's used")
    expect(md).toContain('### Future integrations')
    expect(md).toContain('SignJWT') // the going-further JWT snippet
    expect(md).toContain('JWT_SECRET must contain at least 32 bytes')
    expect(md).not.toContain("'dev-only-secret'")
  })
})
