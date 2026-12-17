import { afterEach, describe, expect, jest, test } from '@jest/globals'
import { CLI_HELP, main, start } from '../cli'
import { ConfigError } from '../config/validate'
import type { RunResult } from '../pipeline'

// main() is the whole CLI: what it prints and the exit code index.ts sets.

const base: RunResult = {
  targetDir: 'my-app',
  deps: { root: {}, client: {}, server: {} },
  written: ['package.json'],
  skipped: [],
  dependencyChanges: [],
  pulled: []
}

async function runMain(argv: string[], result: RunResult | Error) {
  const out: string[] = []
  const err: string[] = []
  const run = jest.fn(async () => {
    if (result instanceof Error) throw result
    return result
  })
  const code = await main(argv, undefined, {
    log: line => out.push(line),
    error: line => err.push(line),
    run
  })
  return { code, out: out.join('\n'), err: err.join('\n'), run }
}

describe('main', () => {
  test.each([['--help'], ['-h']])('%s prints the help and exits 0 without running', async flag => {
    const { code, out, run } = await runMain(['new', flag], base)
    expect(code).toBe(0)
    expect(out).toBe(CLI_HELP)
    expect(run).not.toHaveBeenCalled()
  })

  test('a new project prints Scaffolded, the dev command and the provenance note', async () => {
    const { code, out } = await runMain(['--yes'], { ...base, packageManager: 'pnpm' })
    expect(code).toBe(0)
    expect(out).toContain('Scaffolded my-app (1 file(s) written).')
    expect(out).toContain('Next:\n  cd my-app\n  pnpm run dev')
    expect(out).toContain('bsv-scaffold.json for exact provenance')
    expect(out).not.toContain('Dependency ranges:')
    expect(out).not.toContain('Dependencies')
  })

  test('skipped files or nothing written print Updated; the dev command defaults to npm', async () => {
    expect((await runMain(['--yes'], { ...base, skipped: ['a'] })).out).toContain(
      'Updated my-app (1 file(s) written).'
    )
    const none = await runMain(['--yes'], { ...base, written: [] })
    expect(none.out).toContain('Updated my-app (0 file(s) written).')
    expect(none.out).toContain('  npm run dev')
  })

  test('a run in the current directory prints no cd line', async () => {
    for (const targetDir of ['.', process.cwd()]) {
      const { out } = await runMain(['--yes'], { ...base, targetDir })
      expect(out).toContain('Next:\n  npm run dev')
      expect(out).not.toContain('cd ')
    }
  })

  test('an add run prints Updated even when every file was written', async () => {
    const { out } = await runMain(['add', '--yes'], { ...base, mode: 'add' })
    expect(out).toContain('Updated my-app (1 file(s) written).')
    expect(out).not.toContain('Scaffolded')
  })

  test('lists the files written, overwritten and skipped', async () => {
    const { out } = await runMain(['add', '--force', '--yes'], {
      ...base,
      mode: 'add',
      written: ['src/bsv/a.ts', 'src/bsv/b.ts'],
      overwritten: ['src/bsv/b.ts'],
      skipped: ['src/bsv/c.ts']
    })
    expect(out).toContain('Written:\n  src/bsv/a.ts\n')
    expect(out).toContain('Overwritten:\n  src/bsv/b.ts\n')
    expect(out).toContain('Skipped (already present; pass --force to overwrite):\n  src/bsv/c.ts')
    expect(out).not.toContain('Written:\n  src/bsv/a.ts\n  src/bsv/b.ts')
  })

  test('Next names VITE_API_URL for a production build only when the client reads it', async () => {
    const { out } = await runMain(['--yes'], { ...base, needsApiUrl: true })
    expect(out).toContain(
      "  npm run dev\n  Before a production build, set VITE_API_URL to your API's HTTPS URL."
    )
    expect((await runMain(['--yes'], base)).out).not.toContain('VITE_API_URL')
  })

  test('lists hook files that re-export older provider files, and how to migrate', async () => {
    const { out } = await runMain(['add', '--yes'], {
      ...base,
      mode: 'add',
      legacy: ['src/bsv/useWallet.ts']
    })
    expect(out).toContain(
      'Legacy wiring (re-exports the hook from the 1.3.0 provider file; AGENTS.md says how to migrate):\n  src/bsv/useWallet.ts'
    )
    expect((await runMain(['add', '--yes'], { ...base, mode: 'add' })).out).not.toContain(
      'Legacy wiring'
    )
  })

  test('after --skip-install, Next names the install command before the dev command', async () => {
    const { out } = await runMain(['--skip-install', '--yes'], {
      ...base,
      installed: false,
      packageManager: 'pnpm',
      installCommand: 'pnpm run install:apps'
    })
    expect(out).toContain('Next:\n  cd my-app\n  pnpm run install:apps\n  pnpm run dev')
  })

  test('prints the pulled notice and dependency changes after the summary', async () => {
    const { out } = await runMain(['--capabilities', 'tx-core', '--yes'], {
      ...base,
      pulled: [{ id: 'wallet-connect', requiredBy: ['tx-core'] }],
      dependencyChanges: [
        { target: 'root', name: '@bsv/sdk', from: '^2.0.0', to: '^4.0.1', action: 'raised' }
      ]
    })
    const summary = out.indexOf('Scaffolded')
    expect(out.indexOf('Also adding wallet-connect (required by tx-core).')).toBeGreaterThan(
      summary
    )
    expect(out).toContain('\nDependency ranges:\n  ')
    expect(out).toContain('@bsv/sdk')
  })

  test('warns when an owned package is left below the major the generated code needs', async () => {
    const { out } = await runMain(['--yes'], {
      ...base,
      dependencyChanges: [
        {
          target: 'client',
          name: '@bsv/sdk',
          from: '^1.2.0',
          to: '^4.0.1',
          action: 'left',
          reason: 'majorUpgrade'
        }
      ]
    })
    expect(out).toContain(
      'client: @bsv/sdk is "^1.2.0" — warning: the generated code needs ^4.0.1, a major upgrade; re-run with --upgrade-bsv-deps to raise it, or raise it yourself'
    )
  })

  test('reports whether dependencies were installed', async () => {
    expect((await runMain(['--yes'], { ...base, installed: false })).out).toContain(
      'Dependencies were not installed.'
    )
    expect((await runMain(['--yes'], { ...base, installed: true })).out).toContain(
      'Dependencies installed.'
    )
  })

  test('a repository starter points at its README instead of a dev command', async () => {
    const { out } = await runMain(['--yes'], { ...base, starter: 'brc102-frontend' })
    expect(out).toContain('Follow the starter README for its development commands.')
    expect(out).not.toContain('run dev')
  })

  test('a failed run prints the formatted error and exits 1', async () => {
    const { code, out, err } = await runMain(['--yes'], new ConfigError('bad flag'))
    expect(code).toBe(1)
    expect(err).toContain('bad flag')
    expect(out).toBe('')
  })
})

test('main prints run warnings to stderr', async () => {
  const out: string[] = []
  const err: string[] = []
  const code = await main(['--file', 'x.json'], undefined, {
    log: line => out.push(line),
    error: line => err.push(line),
    run: async (_argv, _provider, deps) => {
      deps?.warn?.('unknown key in the --file config: "netwrk"')
      return base
    }
  })
  expect(code).toBe(0)
  expect(err).toEqual(['Warning: unknown key in the --file config: "netwrk"'])
})

describe('main before install', () => {
  const held = {
    target: 'client' as const,
    name: '@bsv/sdk',
    from: '^1.2.0',
    to: '^4.0.1',
    action: 'left' as const,
    reason: 'majorUpgrade' as const
  }
  const pulled = [{ id: 'wallet-connect', requiredBy: ['tx-core'] }]

  async function mainWith(install: 'fails' | 'succeeds') {
    const out: string[] = []
    const err: string[] = []
    const code = await main(['add', '--capabilities', 'tx-core', '--yes'], undefined, {
      log: line => out.push(line),
      error: line => err.push(line),
      run: async (_argv, _provider, deps) => {
        deps?.beforeInstall?.({ pulled, dependencyChanges: [held] })
        if (install === 'fails') throw new Error('command failed (1): npm install')
        return { ...base, mode: 'add', pulled, dependencyChanges: [held], installed: true }
      }
    })
    return { code, out: out.join('\n'), err: err.join('\n') }
  }

  test('a failed install still shows the dependency warning and the pulled notice', async () => {
    const { code, out, err } = await mainWith('fails')
    expect(code).toBe(1)
    expect(out).toContain('Also adding wallet-connect (required by tx-core).')
    expect(out).toContain('re-run with --upgrade-bsv-deps')
    expect(err).toContain('command failed (1): npm install')
  })

  test('a report shown before install is not repeated in the summary', async () => {
    const { code, out } = await mainWith('succeeds')
    expect(code).toBe(0)
    expect(out.split('Also adding wallet-connect')).toHaveLength(2)
    expect(out.split('Dependency ranges:')).toHaveLength(2)
  })
})

describe('start', () => {
  afterEach(() => {
    process.exitCode = undefined
  })

  test('sets the exit code main() resolves to', async () => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined)
    process.exitCode = 9
    start(['--help'])
    await new Promise(resolve => setImmediate(resolve))
    expect(process.exitCode).toBe(0)
    expect(log).toHaveBeenCalledWith(CLI_HELP)
    log.mockRestore()
  })
})
