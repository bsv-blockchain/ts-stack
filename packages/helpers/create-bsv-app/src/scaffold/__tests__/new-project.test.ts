// src/scaffold/__tests__/new-project.test.ts
import { describe, expect, test, beforeEach, afterEach } from '@jest/globals'
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { scaffoldNewProject } from '../new-project'
import type { RunCommand } from '../base-scaffolder'
import type { ProjectConfig } from '../../config/model'
import { defaultTargetPaths } from '../../config/model'

let base: string
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'cba-np-'))
})
afterEach(() => {
  rmSync(base, { recursive: true, force: true })
})

function cfg(over: Partial<ProjectConfig>): ProjectConfig {
  const stack = over.stack ?? {}
  return {
    mode: 'new',
    name: 'demo',
    dir: '.',
    starter: 'custom',
    stack,
    targets: defaultTargetPaths(stack),
    bsvDir: 'src/bsv',
    capabilities: ['wallet-login'],
    glue: false,
    install: false,
    packageManager: 'npm',
    network: 'test',
    ...over
  }
}

describe('scaffoldNewProject', () => {
  test('a failed base generator removes the empty folder it created, but not one it found', () => {
    const failing: RunCommand = () => {
      throw new Error('command failed (1): yarn create vite@9.1.1')
    }
    const react = cfg({ stack: { frontend: { framework: 'react', variant: 'react-ts' } } })
    const created = join(base, 'fresh')
    expect(() => scaffoldNewProject(react, created, { runCommand: failing })).toThrow(
      /command failed/
    )
    expect(existsSync(created)).toBe(false)
    const found = join(base, 'found')
    mkdirSync(found)
    expect(() => scaffoldNewProject(react, found, { runCommand: failing })).toThrow(
      /command failed/
    )
    expect(existsSync(found)).toBe(true)
  })

  test('frontend-only: runs vite (recorded), places react capability files', () => {
    const dir = join(base, 'app')
    const calls: string[][] = []
    const fake: RunCommand = (command, args) => {
      calls.push([command, ...args])
    }
    scaffoldNewProject(
      cfg({ stack: { frontend: { framework: 'react', variant: 'react-ts' } } }),
      dir,
      { runCommand: fake }
    )
    expect(calls.some(c => c.includes('vite@9.1.1'))).toBe(true)
    expect(existsSync(join(dir, 'src/bsv/auth.ts'))).toBe(true)
    expect(existsSync(join(dir, 'src/bsv/useWalletLogin.tsx'))).toBe(true)
    expect(
      JSON.parse(readFileSync(join(dir, 'bsv-scaffold.json'), 'utf8')).stack.frontend.framework
    ).toBe('react')
  })

  test('backend-only: writes express skeleton + server capability files (no command)', () => {
    const dir = join(base, 'api')
    const fake: RunCommand = () => {
      throw new Error('no command expected')
    }
    scaffoldNewProject(cfg({ stack: { backend: { framework: 'express' } } }), dir, {
      runCommand: fake
    })
    expect(existsSync(join(dir, 'src/index.ts'))).toBe(true) // express skeleton
    expect(existsSync(join(dir, 'src/bsv/auth.ts'))).toBe(true)
    expect(existsSync(join(dir, 'src/bsv/loginRoute.ts'))).toBe(true)
  })

  test('monorepo: client/ + server/ + duplicated shared files and a root dev runner', () => {
    const dir = join(base, 'full')
    const fake: RunCommand = () => {}
    scaffoldNewProject(
      cfg({
        stack: {
          frontend: { framework: 'react', variant: 'react-ts' },
          backend: { framework: 'express' }
        }
      }),
      dir,
      { runCommand: fake }
    )
    expect(existsSync(join(dir, 'server/src/index.ts'))).toBe(true)
    expect(existsSync(join(dir, 'client/src/bsv/auth.ts'))).toBe(true)
    expect(existsSync(join(dir, 'server/src/bsv/auth.ts'))).toBe(true) // shared duplicated
    expect(existsSync(join(dir, 'server/src/bsv/loginRoute.ts'))).toBe(true)
    const rootPackage = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    expect(rootPackage.scripts.dev).toBe('node scripts/run-apps.mjs dev')
    expect(existsSync(join(dir, 'scripts/run-apps.mjs'))).toBe(true)
    expect(existsSync(join(dir, 'pnpm-workspace.yaml'))).toBe(false)
  })

  test('throws on a non-empty target dir', () => {
    const dir = join(base, 'taken')
    mkdirSync(dir)
    writeFileSync(join(dir, 'x.txt'), 'hi')
    expect(() =>
      scaffoldNewProject(cfg({ stack: { backend: { framework: 'express' } } }), dir, {
        runCommand: () => {}
      })
    ).toThrow(/not empty/i)
  })

  test('new-mode monorepo with wallet-connect assembles main.tsx, App.tsx, index.ts via assembleAndWrite', () => {
    const dir = join(base, 'wallet')
    const fake: RunCommand = () => {}
    const result = scaffoldNewProject(
      cfg({
        stack: {
          frontend: { framework: 'react', variant: 'react-ts' },
          backend: { framework: 'express' }
        },
        capabilities: ['wallet-connect'],
        glue: true
      }),
      dir,
      { runCommand: fake }
    )

    // main.tsx wraps <App /> in <WalletProviders>
    const mainTsx = readFileSync(join(dir, 'client/src/main.tsx'), 'utf8')
    expect(mainTsx).toContain('<WalletProviders>')

    // App.tsx contains the Home route
    const appTsx = readFileSync(join(dir, 'client/src/App.tsx'), 'utf8')
    expect(appTsx).toContain('<Home')

    // server index.ts contains serverWallet and /health
    const indexTs = readFileSync(join(dir, 'server/src/index.ts'), 'utf8')
    expect(indexTs).toContain('serverWallet')
    expect(indexTs).toContain('/health')

    // written list includes the assembled files
    expect(result.written).toContain('client/src/main.tsx')
    expect(result.written).toContain('client/src/App.tsx')
    expect(result.written).toContain('server/src/index.ts')
  })
})

describe('scaffoldNewProject: explicit single-target folder', () => {
  test('frontend-only with targets.client "web" scaffolds React and everything else into web/', () => {
    const dir = join(base, 'app')
    const calls: Array<{ args: string[]; cwd: string }> = []
    const fake: RunCommand = (_command, args, opts) => {
      calls.push({ args, cwd: opts.cwd })
    }
    const result = scaffoldNewProject(
      cfg({
        stack: { frontend: { framework: 'react', variant: 'react-ts' } },
        targets: { client: 'web' },
        glue: true
      }),
      dir,
      { runCommand: fake }
    )
    // create-vite runs from the parent with the folder name as its argument.
    const vite = calls.find(c => c.args.some(a => a.startsWith('vite@')))
    expect(vite?.cwd).toBe(dir)
    expect(vite?.args).toContain('web')
    expect(existsSync(join(dir, 'web/src/bsv/useWalletLogin.tsx'))).toBe(true)
    expect(existsSync(join(dir, 'web/src/main.tsx'))).toBe(true)
    expect(result.written).toContain('web/src/main.tsx')
    expect(existsSync(join(dir, 'src'))).toBe(false)
    const pkg = JSON.parse(readFileSync(join(dir, 'web/package.json'), 'utf8'))
    expect(pkg.dependencies).toHaveProperty('@bsv/sdk')
    expect(existsSync(join(dir, 'package.json'))).toBe(false)
  })

  test('backend-only with targets.server "api" scaffolds Express and everything else into api/', () => {
    const dir = join(base, 'svc')
    const result = scaffoldNewProject(
      cfg({ stack: { backend: { framework: 'express' } }, targets: { server: 'api' }, glue: true }),
      dir,
      { runCommand: () => {} }
    )
    const pkg = JSON.parse(readFileSync(join(dir, 'api/package.json'), 'utf8'))
    expect(pkg.dependencies).toHaveProperty('express') // the Express skeleton
    expect(pkg.dependencies).toHaveProperty('@bsv/auth') // capability deps
    expect(existsSync(join(dir, 'api/src/bsv/loginRoute.ts'))).toBe(true)
    expect(readFileSync(join(dir, 'api/src/index.ts'), 'utf8')).toContain('loginRoute')
    expect(result.written).toContain('api/src/index.ts')
    expect(existsSync(join(dir, 'package.json'))).toBe(false)
    expect(existsSync(join(dir, 'src'))).toBe(false)
  })
})

describe('scaffoldNewProject names and docs', () => {
  const fullStack = {
    frontend: { framework: 'react' as const, variant: 'react-ts' },
    backend: { framework: 'express' as const }
  }
  // Writes create-vite's index.html, as the real command would.
  const fakeVite: RunCommand = (_command, args, opts) => {
    const name = args.find((_a, i) => args[i - 1]?.startsWith('vite@')) as string
    mkdirSync(join(opts.cwd, name), { recursive: true })
    writeFileSync(
      join(opts.cwd, name, 'index.html'),
      '<head>\n    <title>client</title>\n</head>\n'
    )
  }

  test('backend-only uses the project name for package.json, not the folder (e.g. ".")', () => {
    const dir = join(base, 'api')
    scaffoldNewProject(cfg({ name: 'my-api', stack: { backend: { framework: 'express' } } }), dir, {
      runCommand: () => {}
    })
    expect(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).name).toBe('my-api')
  })

  test('monorepo keeps the server package named server', () => {
    const dir = join(base, 'full')
    scaffoldNewProject(cfg({ name: 'my-app', stack: fullStack }), dir, { runCommand: fakeVite })
    expect(JSON.parse(readFileSync(join(dir, 'server/package.json'), 'utf8')).name).toBe('server')
  })

  test('sets the page title to the project name, HTML-escaped', () => {
    const dir = join(base, 'full')
    scaffoldNewProject(cfg({ name: 'my <app>', stack: fullStack }), dir, { runCommand: fakeVite })
    const html = readFileSync(join(dir, 'client/index.html'), 'utf8')
    expect(html).toContain('<title>my &lt;app&gt;</title>')
    expect(html).not.toContain('<title>client</title>')
  })

  test('writes a root README for people: run, ports, demos, wallet, env, docs', () => {
    const dir = join(base, 'full')
    scaffoldNewProject(
      cfg({
        name: 'my-app',
        stack: fullStack,
        glue: true,
        capabilities: ['wallet-connect', 'tx-core']
      }),
      dir,
      { runCommand: fakeVite }
    )
    const readme = readFileSync(join(dir, 'README.md'), 'utf8')
    for (const s of [
      '# my-app',
      'npm run dev',
      'npm run install:apps',
      'http://localhost:5173',
      'http://localhost:3000',
      '/transactions',
      'BSV Browser',
      'https://browser.bsvb.tech/',
      'https://bsvfaucet.com/',
      'testnet',
      'SERVER_PRIVATE_KEY',
      'server/.env',
      'VITE_API_URL',
      'https://www.createbsvapp.com',
      'AGENTS.md'
    ])
      expect(readme).toContain(s)
  })

  test('a Teratestnet README names the Teratestnet faucet, says no wallet is known and points at testnet', () => {
    const dir = join(base, 'ttn')
    scaffoldNewProject(cfg({ name: 'my-app', stack: fullStack, glue: true, network: 'ttn' }), dir, {
      runCommand: fakeVite
    })
    const readme = readFileSync(join(dir, 'README.md'), 'utf8')
    expect(readme).toContain('Teratestnet')
    expect(readme).toContain('https://faucet-ttn.bsvblockchain.tech/')
    expect(readme).toContain('No public wallet is currently known to support Teratestnet')
    expect(readme).toContain('`VITE_BSV_NETWORK=test`')
    for (const s of ['BSV Browser', 'bsvfaucet.com', 'free testnet coins'])
      expect(readme).not.toContain(s)
  })

  test('the README follows the layout and package manager', () => {
    const dir = join(base, 'api')
    scaffoldNewProject(
      cfg({
        name: 'my-api',
        stack: { backend: { framework: 'express' } },
        packageManager: 'pnpm',
        glue: true
      }),
      dir,
      { runCommand: () => {} }
    )
    const readme = readFileSync(join(dir, 'README.md'), 'utf8')
    expect(readme).toContain('pnpm run dev')
    expect(readme).toContain('`.env`')
    for (const s of ['5173', 'VITE_API_URL', 'install:apps', 'server/.env'])
      expect(readme).not.toContain(s)
  })
})

test('README env groups are separate paragraphs, so the client heading is not part of the server list', () => {
  const dir = join(base, 'full')
  scaffoldNewProject(
    cfg({
      name: 'my-app',
      stack: {
        frontend: { framework: 'react', variant: 'react-ts' },
        backend: { framework: 'express' }
      },
      glue: true
    }),
    dir,
    { runCommand: () => {} }
  )
  expect(readFileSync(join(dir, 'README.md'), 'utf8')).toMatch(/BSV_NETWORK`\.\n\nClient \(/)
})
