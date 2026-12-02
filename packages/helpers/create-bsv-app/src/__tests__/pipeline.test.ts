import { expect, test, beforeEach, afterEach } from '@jest/globals'
import { mkdtempSync, rmSync, existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyConfig, pendingBsvUpgrades } from '../pipeline'
import type { ProjectConfig } from '../config/model'
import type { RunCommand } from '../scaffold/base-scaffolder'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cba-pipe-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

const newConfig: ProjectConfig = {
  mode: 'new',
  name: 'demo',
  dir: '.',
  starter: 'custom',
  stack: { frontend: { framework: 'react', variant: 'react-ts' } },
  targets: { client: '' },
  bsvDir: 'src/bsv',
  capabilities: ['wallet-login'],
  glue: false,
  install: false,
  packageManager: 'npm',
  network: 'test'
}

test('applyConfig new-mode scaffolds via runCommand and reports skipped=[]', () => {
  const calls: string[][] = []
  const fake: RunCommand = (command, args) => {
    calls.push([command, ...args])
  }
  const res = applyConfig(newConfig, dir, { runCommand: fake })
  expect(calls.some(c => c.includes('vite@9.1.1'))).toBe(true)
  // new-mode expands requires: wallet-login → wallet-connect + wallet-login, so auth.ts comes from wallet-connect
  expect(res.written).toContain('src/bsv/auth.ts')
  expect(res.skipped).toEqual([])
  expect(existsSync(join(dir, 'bsv-scaffold.json'))).toBe(true)
})

test('applyConfig add-mode places wallet-login and the wallet-connect it requires', () => {
  // add mode expands requires like new mode: wallet-connect's files, deps and manifest entry come along
  const addConfig: ProjectConfig = { ...newConfig, mode: 'add' }
  const boom: RunCommand = () => {
    throw new Error('must not run a command in add mode')
  }
  const res = applyConfig(addConfig, dir, { runCommand: boom, force: false })
  expect(res.written).toContain('src/bsv/auth.ts') // wallet-connect's shared file
  expect(res.written).toContain('src/bsv/useWalletLogin.tsx')
  expect(res.deps.client['@bsv/sdk']).toBeDefined()
  const manifest = JSON.parse(readFileSync(join(dir, 'bsv-scaffold.json'), 'utf8'))
  expect(manifest.capabilities).toEqual(['wallet-connect', 'wallet-login'])
})

test('applyConfig add-mode keeps an installed wallet-connect file unless forced', () => {
  const addConfig: ProjectConfig = {
    ...newConfig,
    mode: 'add',
    capabilities: ['wallet-connect', 'tx-core']
  }
  mkdirSync(join(dir, 'src', 'bsv'), { recursive: true })
  writeFileSync(join(dir, 'src', 'bsv', 'auth.ts'), '// SENTINEL', 'utf8')
  const kept = applyConfig(addConfig, dir, { runCommand: () => {}, force: false })
  expect(kept.skipped).toContain('src/bsv/auth.ts')
  expect(readFileSync(join(dir, 'src', 'bsv', 'auth.ts'), 'utf8')).toBe('// SENTINEL')
  const manifest = JSON.parse(readFileSync(join(dir, 'bsv-scaffold.json'), 'utf8'))
  expect(manifest.capabilities).toEqual(['wallet-connect', 'tx-core']) // not duplicated
  const forced = applyConfig(addConfig, dir, { runCommand: () => {}, force: true })
  expect(forced.written).toContain('src/bsv/auth.ts')
  expect(readFileSync(join(dir, 'src', 'bsv', 'auth.ts'), 'utf8')).not.toBe('// SENTINEL')
  expect(kept.overwritten).toEqual([])
  expect(forced.overwritten).toContain('src/bsv/auth.ts')
  expect(forced.overwritten).not.toContain('src/bsv/useTransactions.ts')
  expect(forced.mode).toBe('add')
})

test('applyConfig reports dependency changes and pulled capabilities before install runs', () => {
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ dependencies: { '@bsv/sdk': '^1.2.0' } }),
    'utf8'
  )
  const events: string[] = []
  const pulled = [{ id: 'wallet-connect', requiredBy: ['tx-core'] }]
  const failingInstall: RunCommand = () => {
    events.push('install')
    throw new Error('ERESOLVE')
  }
  expect(() =>
    applyConfig(
      {
        ...newConfig,
        mode: 'add',
        install: true,
        capabilities: ['wallet-connect', 'tx-core'],
        pulled
      },
      dir,
      {
        runCommand: failingInstall,
        beforeInstall: report => {
          events.push('report')
          expect(report.pulled).toEqual(pulled)
          expect(report.dependencyChanges).toContainEqual(
            expect.objectContaining({ name: '@bsv/sdk', action: 'left', reason: 'majorUpgrade' })
          )
        }
      }
    )
  ).toThrow('ERESOLVE')
  expect(events).toEqual(['report', 'install'])
})

test('applyConfig does not report before install when the install is skipped', () => {
  let reported = false
  applyConfig({ ...newConfig, mode: 'add' }, dir, {
    runCommand: () => {},
    beforeInstall: () => {
      reported = true
    }
  })
  expect(reported).toBe(false)
})

test('applyConfig names the install command a skipped install leaves to run', () => {
  const noop: RunCommand = () => {}
  const fullStack: ProjectConfig = {
    ...newConfig,
    packageManager: 'pnpm',
    stack: { ...newConfig.stack, backend: { framework: 'express' } },
    targets: { client: 'client', server: 'server' }
  }
  const multi = applyConfig(fullStack, join(dir, 'multi'), { runCommand: noop })
  expect(multi.installCommand).toBe('pnpm run install:apps')
  expect(multi.mode).toBe('new')
  const single = applyConfig(newConfig, join(dir, 'single'), { runCommand: noop })
  expect(single.installCommand).toBe('npm install')
  const installed = applyConfig({ ...newConfig, install: true }, join(dir, 'installed'), {
    runCommand: noop
  })
  expect(installed.installCommand).toBeUndefined()
})

test('applyConfig carries the resolved pulled list on the result', () => {
  const pulled = [{ id: 'wallet-connect', requiredBy: ['wallet-login'] }]
  const res = applyConfig({ ...newConfig, mode: 'add', pulled }, dir, {
    runCommand: () => {},
    force: false
  })
  expect(res.pulled).toEqual(pulled)
  expect(applyConfig({ ...newConfig, mode: 'add' }, dir, { runCommand: () => {} }).pulled).toEqual(
    []
  )
})

test('applyConfig add-mode with force:false preserves an existing util file', () => {
  const addConfig: ProjectConfig = { ...newConfig, mode: 'add' }
  const noop: RunCommand = () => {}
  // pre-create the useWalletLogin.tsx with sentinel content
  mkdirSync(join(dir, 'src', 'bsv'), { recursive: true })
  writeFileSync(join(dir, 'src', 'bsv', 'useWalletLogin.tsx'), '// SENTINEL', 'utf8')
  const res = applyConfig(addConfig, dir, { runCommand: noop, force: false })
  expect(res.skipped).toContain('src/bsv/useWalletLogin.tsx')
  expect(res.written).not.toContain('src/bsv/useWalletLogin.tsx')
  expect(readFileSync(join(dir, 'src', 'bsv', 'useWalletLogin.tsx'), 'utf8')).toBe('// SENTINEL')
})

test('applyConfig new-mode written includes AGENTS.md, manifest, and main.tsx (matches /plan)', () => {
  const calls: string[][] = []
  const fake: RunCommand = (command, args) => {
    calls.push([command, ...args])
  }
  const glueConfig: ProjectConfig = { ...newConfig, glue: true }
  const res = applyConfig(glueConfig, dir, { runCommand: fake })
  expect(res.written).toContain('src/bsv/auth.ts')
  expect(res.written).toContain('AGENTS.md')
  expect(res.written).toContain('bsv-scaffold.json')
  expect(res.written).toContain('src/main.tsx') // assembleAndWrite, new+glue+frontend-only
})

test('applyConfig add-mode written includes AGENTS.md and manifest', () => {
  const addConfig: ProjectConfig = { ...newConfig, mode: 'add' }
  const noop: RunCommand = () => {}
  const res = applyConfig(addConfig, dir, { runCommand: noop, force: false })
  expect(res.written).toContain('AGENTS.md')
  expect(res.written).toContain('bsv-scaffold.json')
})

function oldSdkProject(): ProjectConfig {
  for (const t of ['client', 'server']) {
    mkdirSync(join(dir, t), { recursive: true })
    writeFileSync(
      join(dir, t, 'package.json'),
      JSON.stringify({ dependencies: { '@bsv/sdk': '^2.4.1' } }),
      'utf8'
    )
  }
  return {
    ...newConfig,
    mode: 'add',
    stack: {
      frontend: { framework: 'react', variant: 'react-ts' },
      backend: { framework: 'express' }
    },
    targets: { client: 'client', server: 'server' },
    capabilities: ['tx-core'] // wallet-connect comes along as a requirement
  }
}

const sdkIn = (t: string): string =>
  JSON.parse(readFileSync(join(dir, t, 'package.json'), 'utf8')).dependencies['@bsv/sdk']

test('add mode leaves an old sdk major alone unless upgradeBsvDeps is set', () => {
  const res = applyConfig(oldSdkProject(), dir, { runCommand: () => {}, force: false })
  expect(res.written).toContain('server/src/bsv/auth.ts')
  const manifest = JSON.parse(readFileSync(join(dir, 'bsv-scaffold.json'), 'utf8'))
  expect(manifest.capabilities).toEqual(['wallet-connect', 'tx-core'])
  for (const t of ['client', 'server']) expect(sdkIn(t)).toBe('^2.4.1')
  expect(res.dependencyChanges.filter(c => c.name === '@bsv/sdk')).toEqual([
    {
      target: 'client',
      name: '@bsv/sdk',
      from: '^2.4.1',
      to: '^4.0.1',
      action: 'left',
      reason: 'majorUpgrade'
    },
    {
      target: 'server',
      name: '@bsv/sdk',
      from: '^2.4.1',
      to: '^4.0.1',
      action: 'left',
      reason: 'majorUpgrade'
    }
  ])
})

test('add mode with upgradeBsvDeps raises an old sdk major', () => {
  const config = { ...oldSdkProject(), upgradeBsvDeps: true }
  const res = applyConfig(config, dir, { runCommand: () => {}, force: false })
  for (const t of ['client', 'server']) expect(sdkIn(t)).toBe('^4.0.1')
  expect(res.dependencyChanges).toEqual([
    { target: 'client', name: '@bsv/sdk', from: '^2.4.1', to: '^4.0.1', action: 'raised' },
    { target: 'server', name: '@bsv/sdk', from: '^2.4.1', to: '^4.0.1', action: 'raised' }
  ])
})

test('pendingBsvUpgrades lists the owned majors add mode would leave, without writing', () => {
  const config = oldSdkProject()
  const pending = pendingBsvUpgrades(config, dir)
  expect(pending).toEqual([
    {
      target: 'client',
      name: '@bsv/sdk',
      from: '^2.4.1',
      to: '^4.0.1',
      action: 'left',
      reason: 'majorUpgrade'
    },
    {
      target: 'server',
      name: '@bsv/sdk',
      from: '^2.4.1',
      to: '^4.0.1',
      action: 'left',
      reason: 'majorUpgrade'
    }
  ])
  expect(existsSync(join(dir, 'bsv-scaffold.json'))).toBe(false)
  expect(JSON.parse(readFileSync(join(dir, 'client', 'package.json'), 'utf8'))).toEqual({
    dependencies: { '@bsv/sdk': '^2.4.1' }
  })
  expect(pendingBsvUpgrades({ ...config, mode: 'new' }, dir)).toEqual([])
})

// A project generated by 1.3.0: its provider files create the contexts and export the hooks.
function v130Project(): ProjectConfig {
  const bsv = join(dir, 'client', 'src', 'bsv')
  mkdirSync(bsv, { recursive: true })
  for (const f of ['WalletContext.tsx', 'WalletConnectionContext.tsx'])
    writeFileSync(
      join(bsv, f),
      readFileSync(join(__dirname, 'fixtures', '1.3.0', `${f}.txt`), 'utf8'),
      'utf8'
    )
  return {
    ...oldSdkProject(),
    capabilities: ['wallet-connect', 'tx-core', 'wallet-login']
  }
}

const clientBsv = (f: string): string => readFileSync(join(dir, 'client/src/bsv', f), 'utf8')

test('add mode on a 1.3.0 project re-exports the hooks from the kept provider files', () => {
  const res = applyConfig(v130Project(), dir, { runCommand: () => {}, force: false })
  expect(res.skipped).toEqual(
    expect.arrayContaining([
      'client/src/bsv/WalletContext.tsx',
      'client/src/bsv/WalletConnectionContext.tsx'
    ])
  )
  // one context each: the new hook files must not create a second one
  expect(clientBsv('useWallet.ts')).not.toContain('createContext')
  expect(clientBsv('useWallet.ts')).toMatch(
    /export \{ useWallet\b.*\} from '\.\/WalletContext\.js'/
  )
  expect(clientBsv('useWalletConnection.ts')).not.toContain('createContext')
  expect(clientBsv('useWalletConnection.ts')).toMatch(
    /export \{ useWalletConnection \} from '\.\/WalletConnectionContext\.js'/
  )
  expect(clientBsv('WalletLogin.tsx')).toContain("from './useWallet.js'")
  expect(res.legacy).toEqual([
    'client/src/bsv/useWalletConnection.ts',
    'client/src/bsv/useWallet.ts'
  ])
  expect(readFileSync(join(dir, 'AGENTS.md'), 'utf8')).toContain('Legacy wallet wiring')
})

test('add mode with force regenerates the providers and writes the current hook files', () => {
  const res = applyConfig(v130Project(), dir, { runCommand: () => {}, force: true })
  expect(clientBsv('useWallet.ts')).toContain('createContext')
  expect(clientBsv('WalletContext.tsx')).not.toContain('export function useWallet')
  expect(res.legacy ?? []).toEqual([])
  expect(readFileSync(join(dir, 'AGENTS.md'), 'utf8')).not.toContain('Legacy wallet wiring')
})

test('add mode over current provider files writes the current hook files', () => {
  const config = oldSdkProject()
  applyConfig(config, dir, { runCommand: () => {}, force: false })
  rmSync(join(dir, 'client/src/bsv/useWallet.ts'))
  const res = applyConfig(config, dir, { runCommand: () => {}, force: false })
  expect(clientBsv('useWallet.ts')).toContain('createContext')
  expect(res.legacy ?? []).toEqual([])
})

test.each([
  [
    false,
    'export default function App () { return <main /> }',
    'has no router yet',
    'Add inside <Routes>'
  ],
  [
    true,
    "import { BrowserRouter } from 'react-router-dom'\nexport default function App () { return <BrowserRouter /> }",
    'Add inside <Routes>',
    'No router in'
  ]
])(
  'add mode AGENTS.md routes snippet follows the app (router: %s)',
  (_router, app, shown, hidden) => {
    mkdirSync(join(dir, 'src'), { recursive: true })
    writeFileSync(join(dir, 'src', 'App.tsx'), app, 'utf8')
    applyConfig({ ...newConfig, mode: 'add' }, dir, { runCommand: () => {}, force: false })
    const md = readFileSync(join(dir, 'AGENTS.md'), 'utf8')
    expect(md).toContain(shown)
    expect(md).not.toContain(hidden)
  }
)

test('applyConfig says whether the client reads VITE_API_URL', () => {
  const noop: RunCommand = () => {}
  expect(applyConfig({ ...newConfig, mode: 'add' }, dir, { runCommand: noop }).needsApiUrl).toBe(
    true
  )
  const backendOnly: ProjectConfig = {
    ...newConfig,
    mode: 'add',
    stack: { backend: { framework: 'express' } },
    targets: { server: '' },
    capabilities: ['wallet-connect', 'tx-core'] // wallet-connect has no client here
  }
  expect(applyConfig(backendOnly, dir, { runCommand: noop }).needsApiUrl).toBe(false)
})
