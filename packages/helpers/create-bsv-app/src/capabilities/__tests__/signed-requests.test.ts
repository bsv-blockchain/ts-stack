import { describe, expect, test } from '@jest/globals'
import { signedRequests } from '../signed-requests'
import { newBuilder } from '../../scaffold/base-app'
import { renderPage, walk } from '../../__tests__/helpers/render-page'

const ctx = {
  name: 'demo',
  network: 'test' as const,
  bsvDir: 'src/bsv',
  stack: {},
  layout: 'monorepo' as const
}

describe('signed-requests (variant)', () => {
  test('requires wallet-connect', () => {
    expect(signedRequests.requires).toEqual(['wallet-connect'])
    expect(signedRequests.roles).toEqual(['client', 'server'])
  })
  test('client helper binds proof to { action, body }', () => {
    const client = signedRequests.files(ctx).client ?? []
    expect(client.map(f => f.path).sort()).toEqual([
      'SignedRequestDemo.tsx',
      'signedRequest.ts',
      'useSignedRequest.ts'
    ])
    const helper = client.find(f => f.path === 'signedRequest.ts')
    expect(helper?.content).toContain('createAuthProof')
    expect(helper?.content).toContain('body')
  })
  test('server verify is a framework-agnostic function (no express import)', () => {
    const server = signedRequests.files(ctx).server ?? []
    const verify = server.find(f => f.path === 'verifySignedRequest.ts')
    expect(verify?.content).toContain('verifyAuthProof')
    expect(verify?.content).not.toContain("from 'express'")
  })
  test('client files include SignedRequestDemo.tsx', () => {
    const client = signedRequests.files(ctx).client ?? []
    const paths = client.map(f => f.path)
    expect(paths).toContain('SignedRequestDemo.tsx')
  })
  test('counterparty auto-resolves: hook serverIdentityKey is optional, demo needs no key', () => {
    const client = signedRequests.files(ctx).client ?? []
    const hook = client.find(f => f.path === 'useSignedRequest.ts')
    const demo = client.find(f => f.path === 'SignedRequestDemo.tsx')
    expect(hook?.content).toContain('getServerIdentity')
    expect(hook?.content).toContain('apiFetch')
    expect(hook?.content).not.toContain('fetch(API_BASE_URL')
    expect(hook?.content).toContain('serverIdentityKey?: string')
    expect(hook?.content).toContain('requireIdentityKey')
    expect(demo?.content).toContain('useSignedRequest()')
    expect(demo?.content).not.toContain("SERVER_IDENTITY_KEY = ''")
  })
  test('baseEdits adds route descriptor and server verify route', () => {
    const builder = newBuilder()
    signedRequests.baseEdits?.({ builder, ctx })
    expect(builder.app.routes).toContainEqual({
      path: '/signed-demo',
      component: 'SignedRequestDemo',
      importPath: './bsv/SignedRequestDemo',
      label: 'Signed request demo'
    })
    expect(builder.server.routes.join()).toContain('verifySignedRequest')
    expect(builder.server.routes.join()).toContain('consumeNonce')
    expect(builder.server.routes.join()).not.toContain('async () => true')
    expect(builder.server.routes.join()).toContain("error: 'invalid proof'")
    expect(builder.server.routes.join()).not.toContain('.json(r)')
  })
  test('demo page renders a removable step-by-step activity log', () => {
    const page = (signedRequests.files(ctx).client ?? []).find(
      f => f.path === 'SignedRequestDemo.tsx'
    )
    expect(page?.content).toContain('demo activity log (safe to delete)')
    expect(page?.content).toContain('Signing a request proof')
  })
  test('outside a React Router the back link is a plain anchor, not a Link that would throw', () => {
    const page = (signedRequests.files(ctx).client ?? []).find(
      f => f.path === 'SignedRequestDemo.tsx'
    )
    const modules = {
      './ConnectWallet.js': { ConnectWallet: 'ConnectWallet' },
      './useSignedRequest.js': {
        useSignedRequest: () => ({ signedFetch: null, connected: false })
      },
      './apiClient.js': {}
    }
    const render = (inRouter: boolean) =>
      walk(renderPage(page?.content ?? '', 'SignedRequestDemo', modules, inRouter))
    const outside = render(false)
    expect(outside.map(e => e.type)).not.toContain('Link')
    expect(outside.some(e => e.type === 'a' && e.props.href === '/')).toBe(true)
    expect(render(true).map(e => e.type)).toContain('Link')
  })
  test('agentsSection has the How it works / Future integrations structure', () => {
    const md = signedRequests.agentsSection(ctx)
    expect(md).toContain('### How it works')
    expect(md).toContain('### Future integrations')
    expect(md).toContain('independently validated key')
  })

  test('frontend-only: says the backend must provide the route and verify the proof', () => {
    const line = 'Your backend must provide `POST /api/echo` (or your own route)'
    const frontendOnly = signedRequests.agentsSection({ ...ctx, layout: 'frontend-only' })
    expect(frontendOnly).toContain(line)
    expect(frontendOnly).toContain('`verifyAuthProof` from `auth.ts`')
    for (const layout of ['monorepo', 'backend-only'] as const)
      expect(signedRequests.agentsSection({ ...ctx, layout })).not.toContain(line)
  })
})

describe('/api/echo route', () => {
  // Runs the generated route line against a recording app and response.
  function echo(body: unknown, verify: () => Promise<unknown> = async () => ({ valid: true })) {
    const b = newBuilder()
    signedRequests.baseEdits?.({ builder: b, ctx })
    const handlers: Array<(req: unknown, res: unknown) => Promise<void>> = []
    const app = {
      post: (_path: string, h: (req: unknown, res: unknown) => Promise<void>) => handlers.push(h)
    }
    new Function(
      'app',
      'verifySignedRequest',
      'serverWallet',
      'consumeNonce',
      b.server.routes.join('\n')
    )(app, verify, {}, () => true)
    const sent: { status: number; json?: unknown } = { status: 200 }
    const res = {
      status(code: number) {
        sent.status = code
        return res
      },
      json(value: unknown) {
        sent.json = value
        return res
      }
    }
    return { run: async () => await handlers[0]({ body }, res), sent }
  }
  test.each([[undefined], [null], ['text'], [{}], [{ body: 1 }]])(
    'answers 400 JSON for a request without a proof (%j), without verifying',
    async body => {
      let verified = false
      const r = echo(body, async () => {
        verified = true
        return { valid: true }
      })
      await r.run()
      expect(r.sent.status).toBe(400)
      expect(r.sent.json).toEqual({ error: expect.any(String) })
      expect(verified).toBe(false)
    }
  )
  test('a request with a proof is verified as before', async () => {
    const r = echo({ proof: { p: 1 }, body: { hello: 'world' } }, async () => ({
      valid: true,
      identityKey: 'k'
    }))
    await r.run()
    expect(r.sent).toEqual({ status: 200, json: { valid: true, identityKey: 'k' } })
  })
})
