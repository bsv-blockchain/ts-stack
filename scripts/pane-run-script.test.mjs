import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import test from 'node:test'

const require = createRequire(import.meta.url)
const runner = require('./pane-run-script.js')

const MAIN = '/repo/ts-stack'
const WORKTREE = '/repo/ts-stack/worktrees/feature'
const OTHER = '/repo/ts-stack/worktrees/other'

test('the CLI runs only when invoked directly', () => {
  const script = require.resolve('./pane-run-script.js')
  const direct = spawnSync(process.execPath, [script, 'unknown-target'], { encoding: 'utf8' })
  assert.equal(direct.status, 1)
  assert.match(direct.stdout, /unknown target "unknown-target"/)

  const imported = spawnSync(
    process.execPath,
    ['-e', 'require(process.argv[1])', script, 'unknown-target'],
    {
      encoding: 'utf8'
    }
  )
  assert.equal(imported.status, 0)
  assert.equal(imported.stdout, '')
})

test('isOwnedPath excludes worktrees nested inside the main checkout', () => {
  const worktrees = [WORKTREE, OTHER]
  assert.equal(runner.isOwnedPath(`${MAIN}/docs-site`, MAIN, worktrees), true)
  assert.equal(runner.isOwnedPath(`${WORKTREE}/docs-site`, MAIN, worktrees), false)
  assert.equal(runner.isOwnedPath(`${WORKTREE}/docs-site`, WORKTREE, [MAIN, OTHER]), true)
  assert.equal(runner.isOwnedPath(`${OTHER}/docs-site`, WORKTREE, [MAIN, OTHER]), false)
  assert.equal(runner.isOwnedPath('/repo/ts-stack-copy/docs-site', MAIN, worktrees), false)
  assert.equal(runner.isOwnedPath('relative/path', MAIN, worktrees), false)
})

test('isOwnDevServer needs a dev-server command and an owned working directory', () => {
  const context = {
    root: WORKTREE,
    targetDir: `${WORKTREE}/docs-site`,
    otherWorktrees: [MAIN, OTHER]
  }
  const vite = `node ${WORKTREE}/node_modules/.pnpm/vite@8/node_modules/vite/bin/vite.js --port 5230`
  assert.equal(
    runner.isOwnDevServer({ commandLine: vite, cwd: `${WORKTREE}/docs-site` }, context),
    true
  )
  // Same checkout, other target directory: never killed for this target.
  assert.equal(
    runner.isOwnDevServer({ commandLine: vite, cwd: `${WORKTREE}/apps/lch-reference` }, context),
    false
  )
  // The main checkout's server, seen from a worktree.
  assert.equal(
    runner.isOwnDevServer({ commandLine: vite, cwd: `${MAIN}/docs-site` }, context),
    false
  )
  // Not a dev server, even inside the target directory.
  assert.equal(
    runner.isOwnDevServer(
      { commandLine: 'postgres -D data', cwd: `${WORKTREE}/docs-site` },
      context
    ),
    false
  )
  // Windows has no cwd. A Vite path under the checkout root is not this target:
  // lch-reference must not be killed when it falls onto output-knowledge's port.
  assert.equal(runner.isOwnDevServer({ commandLine: vite, cwd: null }, context), false)
  assert.equal(
    runner.isOwnDevServer({ commandLine: `${vite} ${WORKTREE}/docs-site`, cwd: null }, context),
    true
  )
  assert.equal(
    runner.isOwnDevServer(
      { commandLine: `${vite} ${WORKTREE}/apps/lch-reference`, cwd: null },
      context
    ),
    false
  )
  // Bare node matches every Node listener, including ones inside the target directory.
  assert.equal(
    runner.isOwnDevServer(
      { commandLine: `node ${WORKTREE}/docs-site/scripts/build-manifest.mjs`, cwd: null },
      context
    ),
    false
  )
  assert.equal(runner.isOwnDevServer({ commandLine: '', cwd: null }, context), false)
  // A checkout path that contains "vite" does not make any Node process a Vite server.
  assert.equal(
    runner.isOwnDevServer(
      { commandLine: 'node /src/bump-vite/docs-site/server.mjs', cwd: null },
      { root: '/src/bump-vite', targetDir: '/src/bump-vite/docs-site', otherWorktrees: [] }
    ),
    false
  )
})

test('commandLinePaths reads quoted and unquoted absolute paths', () => {
  assert.deepEqual(
    runner.commandLinePaths('"C:\\Program Files\\node.exe" /a/vite.js --port 1 rel/x'),
    process.platform === 'win32' ? ['C:\\Program Files\\node.exe', '/a/vite.js'] : ['/a/vite.js']
  )
})

test('portBlock uses PANE_PORT and otherwise a stable hash per checkout kind', () => {
  const worktree = { root: WORKTREE, isWorktree: true }
  const main = { root: MAIN, isWorktree: false }
  assert.deepEqual(runner.portBlock({ PANE_PORT: '5230' }, worktree), {
    start: 5230,
    source: 'PANE_PORT'
  })
  for (const value of ['', 'abc', '0', '65530']) {
    assert.notEqual(runner.portBlock({ PANE_PORT: value }, worktree).source, 'PANE_PORT')
  }
  const worktreeBlock = runner.portBlock({}, worktree)
  const mainBlock = runner.portBlock({}, main)
  assert.equal(worktreeBlock.start, runner.portBlock({}, worktree).start)
  assert.ok(worktreeBlock.start >= 4000 && worktreeBlock.start <= 4990)
  assert.ok(mainBlock.start >= 3000 && mainBlock.start <= 3990)
  assert.equal(worktreeBlock.start % 10, 0)
})

test('candidatePorts stays inside the 10-port block and starts at the target offset', () => {
  assert.deepEqual(
    runner.candidatePorts(5230, 0),
    [5230, 5231, 5232, 5233, 5234, 5235, 5236, 5237, 5238, 5239]
  )
  assert.deepEqual(runner.candidatePorts(5230, 2).slice(0, 3), [5232, 5233, 5234])
  assert.deepEqual(runner.candidatePorts(5230, 2).at(-1), 5231)
})

test('parseNetstatPids finds IPv4 and IPv6 listeners for the exact port only', () => {
  const output = [
    '  TCP    0.0.0.0:5230           0.0.0.0:0              LISTENING       4242',
    '  TCP    [::]:5230              [::]:0                 LISTENING       4243',
    '  TCP    0.0.0.0:52300          0.0.0.0:0              LISTENING       9999',
    '  TCP    127.0.0.1:5230         127.0.0.1:61000        ESTABLISHED     7777',
    '  TCP    0.0.0.0:5230           0.0.0.0:0              LISTENING       0'
  ].join('\r\n')
  assert.deepEqual(runner.parseNetstatPids(output, 5230), [4242, 4243])
})

test('parseWorktreeList reads porcelain output', () => {
  const output = `worktree ${MAIN}\nHEAD abc\nbranch refs/heads/main\n\nworktree ${WORKTREE}\nHEAD def\n`
  assert.deepEqual(runner.parseWorktreeList(output), [resolve(MAIN), resolve(WORKTREE)])
})

test('packageEntryFiles lists the root export, main and module', () => {
  assert.deepEqual(
    runner
      .packageEntryFiles({
        main: './dist/cjs/mod.js',
        exports: {
          '.': { import: { types: './dist/types/mod.d.ts', default: './dist/esm/mod.js' } },
          './*': './dist/esm/*.js'
        }
      })
      .sort(),
    ['./dist/cjs/mod.js', './dist/esm/mod.js', './dist/types/mod.d.ts']
  )
  assert.deepEqual(runner.packageEntryFiles({ exports: './index.js' }), ['./index.js'])
})

test('nodeInstallIsStale compares the pnpm lock file with the installed copy', t => {
  const dir = mkdtempSync(join(tmpdir(), 'pane-run-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  assert.match(runner.nodeInstallIsStale(dir), /node_modules is missing/)
  mkdirSync(join(dir, 'node_modules', '.pnpm'), { recursive: true })
  assert.match(runner.nodeInstallIsStale(dir), /lock.yaml is missing/)
  writeFileSync(join(dir, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n')
  writeFileSync(join(dir, 'node_modules', '.pnpm', 'lock.yaml'), 'lockfileVersion: 9\n')
  assert.equal(runner.nodeInstallIsStale(dir), null)
  writeFileSync(join(dir, 'pnpm-lock.yaml'), 'lockfileVersion: 9\nchanged: true\n')
  assert.match(runner.nodeInstallIsStale(dir), /changed since the last install/)
})

test('dependency reinstall matches CONTRIBUTING.md and CI', () => {
  assert.deepEqual(runner.PNPM_INSTALL_ARGS, ['install', '--frozen-lockfile', '--ignore-scripts'])
  assert.deepEqual(runner.PNPM_REBUILD_ARGS, ['rebuild', 'esbuild'])
  const source = readFileSync(new URL('./pane-run-script.js', import.meta.url), 'utf8')
  assert.match(source, /runVisible\('pnpm', PNPM_INSTALL_ARGS/)
  assert.match(source, /runVisible\('pnpm', PNPM_REBUILD_ARGS/)
})

test('resolveTarget accepts only the three Vite apps', () => {
  const checkout = { root: '/repo/ts-stack' }
  assert.equal(
    runner.resolveTarget('docs-site', checkout).targetDir,
    join('/repo/ts-stack', 'docs-site')
  )
  assert.equal(runner.resolveTarget('lch-reference', checkout).dir, 'apps/lch-reference')
  assert.equal(runner.resolveTarget('output-knowledge-reference', checkout).offset, 2)
  assert.throws(() => runner.resolveTarget('infra/wab', checkout), /unknown target/)
  assert.throws(() => runner.resolveTarget('apps/lch-reference', checkout), /unknown target/)
  assert.throws(() => runner.resolveTarget('Cargo.toml', checkout), /docs-site, lch-reference/)
})

test('viteDevArgs names the target directory and pins the port', () => {
  const target = join('repo', 'docs-site')
  assert.deepEqual(runner.viteDevArgs('vite.js', target, 5230, ['--host']), [
    'vite.js',
    resolve(target),
    '--port',
    '5230',
    '--strictPort',
    '--host'
  ])
})

test('pnpmInvocation runs a Windows cmd shim through node, including paths with spaces', t => {
  const dir = mkdtempSync(join(tmpdir(), 'pane run '))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const entry = join(dir, 'node_modules', 'corepack', 'dist', 'pnpm.js')
  mkdirSync(join(dir, 'node_modules', 'corepack', 'dist'), { recursive: true })
  writeFileSync(entry, '')
  const shim = join(dir, 'pnpm.cmd')
  writeFileSync(
    shim,
    [
      '@SETLOCAL',
      '@IF EXIST "%~dp0\\node.exe" (',
      '  "%~dp0\\node.exe"  "%~dp0\\node_modules\\corepack\\dist\\pnpm.js" %*',
      ') ELSE (',
      '  node  "%~dp0\\node_modules\\corepack\\dist\\pnpm.js" %*',
      ')'
    ].join('\r\n')
  )
  assert.equal(runner.pnpmJsEntry(shim), entry)
  assert.deepEqual(
    runner.pnpmInvocation(shim, ['install', '--frozen-lockfile', '--ignore-scripts'], true),
    {
      command: process.execPath,
      args: [entry, 'install', '--frozen-lockfile', '--ignore-scripts']
    }
  )

  const npmShim = join(dir, 'pnpm-npm.cmd')
  const npmEntry = join(dir, 'node_modules', 'pnpm', 'bin', 'pnpm.cjs')
  mkdirSync(join(dir, 'node_modules', 'pnpm', 'bin'), { recursive: true })
  writeFileSync(npmEntry, '')
  writeFileSync(npmShim, '"%NODE_EXE%" "%~dp0\\node_modules\\pnpm\\bin\\pnpm.cjs" %*\r\n')
  assert.equal(runner.pnpmJsEntry(npmShim), npmEntry)
  const dp0Shim = join(dir, 'pnpm-dp0.cmd')
  writeFileSync(dp0Shim, '"%_prog%" "%dp0%\\node_modules\\corepack\\dist\\pnpm.js" %*\r\n')
  assert.equal(runner.pnpmJsEntry(dp0Shim), entry)
  const fallback = join(dir, 'fallback.cmd')
  writeFileSync(fallback, '"%_prog%" "%~dp0\\missing.js" %*\r\n')
  assert.equal(runner.pnpmJsEntry(fallback), entry)

  assert.deepEqual(runner.pnpmInvocation('/usr/bin/pnpm', ['rebuild', 'esbuild'], false), {
    command: '/usr/bin/pnpm',
    args: ['rebuild', 'esbuild']
  })
  assert.deepEqual(runner.pnpmInvocation('C:\\Program Files\\pnpm\\pnpm.exe', ['install'], true), {
    command: 'C:\\Program Files\\pnpm\\pnpm.exe',
    args: ['install']
  })
  const emptyDir = join(dir, 'empty')
  mkdirSync(emptyDir)
  writeFileSync(join(emptyDir, 'pnpm.cmd'), '@ECHO off\r\n')
  assert.equal(runner.pnpmJsEntry(join(emptyDir, 'pnpm.cmd')), null)
  assert.throws(
    () => runner.pnpmInvocation(join(emptyDir, 'pnpm.cmd'), ['install'], true),
    /refusing to run a \.cmd file through a shell/
  )
})

test('the runner does not spawn through a shell', () => {
  const source = readFileSync(new URL('./pane-run-script.js', import.meta.url), 'utf8')
  assert.equal(/\bshell\s*:/.test(source), false)
  assert.equal(source.includes('needsShell'), false)
})

test('isPortFree sees a listener on any address family', async t => {
  for (const host of ['127.0.0.1', '::1', '::']) {
    const server = net.createServer()
    const listening = await new Promise(resolve => {
      server.once('error', () => resolve(false))
      server.listen({ port: 0, host, ipv6Only: true }, () => resolve(true))
    })
    if (!listening) {
      t.diagnostic(`${host} is not available on this host`)
      continue
    }
    const { port } = server.address()
    assert.equal(await runner.isPortFree(port), false, `listener on ${host}`)
    await new Promise(resolve => server.close(resolve))
  }
})
