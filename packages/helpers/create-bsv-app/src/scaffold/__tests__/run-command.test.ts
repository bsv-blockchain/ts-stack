import { describe, expect, jest, test } from '@jest/globals'
import { spawnSync, type SpawnSyncOptions } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeCommandOutput, makeRunCommand } from '../run-command'

test('runs with stdin NOT inherited so interactive generators stay non-interactive', () => {
  let captured: SpawnSyncOptions | undefined
  const run = makeRunCommand((_c, _a, options) => {
    captured = options
    return { status: 0 }
  })
  run('npm', ['create', 'vite@latest', 'app'], { cwd: '/tmp/x' })
  expect(captured?.stdio).toEqual(['ignore', 'inherit', 'inherit'])
  expect(captured?.cwd).toBe('/tmp/x')
})

test('forwards command and args verbatim', () => {
  const seen: Array<{ command: string; args: string[] }> = []
  const run = makeRunCommand((command, args) => {
    seen.push({ command, args })
    return { status: 0 }
  }, 'linux')
  run('pnpm', ['create', 'vite@latest', 'app', '--template', 'react-ts'], { cwd: '.' })
  expect(seen).toEqual([
    { command: 'pnpm', args: ['create', 'vite@latest', 'app', '--template', 'react-ts'] }
  ])
})

test('throws on non-zero exit status', () => {
  const run = makeRunCommand(() => ({ status: 1 }))
  expect(() => run('npm', ['x'], { cwd: '.' })).toThrow(/command failed \(1\)/)
})

test('throws on spawn error', () => {
  const run = makeRunCommand(() => ({ status: null, error: new Error('ENOENT') }))
  expect(() => run('nope', [], { cwd: '.' })).toThrow(/ENOENT/)
})

describe('on Windows', () => {
  function capture(): {
    calls: Array<{ command: string; args: string[]; options: SpawnSyncOptions }>
    run: ReturnType<typeof makeRunCommand>
  } {
    const calls: Array<{ command: string; args: string[]; options: SpawnSyncOptions }> = []
    const run = makeRunCommand((command, args, options) => {
      calls.push({ command, args, options })
      return { status: 0 }
    }, 'win32')
    return { calls, run }
  }

  // shell: true with an args array is Node 24's DEP0190; one quoted command line is not
  test('passes one quoted command line to the shell, with no args array', () => {
    const { calls, run } = capture()
    run('npm', ['create', 'vite@9.1.1', 'my app', '--', '--template', 'react-ts'], { cwd: '.' })
    expect(calls).toEqual([
      {
        command: 'npm create vite@9.1.1 "my app" -- --template react-ts',
        args: [],
        options: expect.objectContaining({ shell: true })
      }
    ])
  })

  // CommandLineToArgvW reads \" as a literal quote, so a trailing backslash run is doubled before the closing quote
  // .\rs\   my dir\\   a\b c
  const backslashArgs = ['.\\rs\\', 'my dir\\\\', 'a\\b c']
  test('doubles trailing backslashes in a quoted argument', () => {
    const { calls, run } = capture()
    run('git', ['clone', 'https://example.com/r.git', ...backslashArgs], { cwd: '.' })
    // ".\rs\\"   "my dir\\\\"   "a\b c"
    expect(calls[0].command).toBe(
      'git clone https://example.com/r.git ".\\rs\\\\" "my dir\\\\\\\\" "a\\b c"'
    )
  })

  const onWindows = process.platform === 'win32' ? test : test.skip
  onWindows('a child process receives a trailing-backslash argument unchanged', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cba-argv-'))
    try {
      const script = join(dir, 'argv.js')
      writeFileSync(script, 'console.log(JSON.stringify(process.argv.slice(2)))')
      const read = makeCommandOutput((c, a, o) => spawnSync(c, a, o), 'win32')
      expect(JSON.parse(read('node', [script, ...backslashArgs]) ?? 'null')).toEqual(backslashArgs)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('refuses an argument the shell would expand or split', () => {
    const { run } = capture()
    expect(() => run('npm', ['create', '%PATH%'], { cwd: '.' })).toThrow(/unsupported character/)
    expect(() => run('npm', ['create', 'a"b'], { cwd: '.' })).toThrow(/unsupported character/)
  })
})

test('elsewhere it spawns the command with its args and no shell', () => {
  let seen: { command: string; args: string[]; shell: unknown } | undefined
  const run = makeRunCommand((command, args, options) => {
    seen = { command, args, shell: options.shell }
    return { status: 0 }
  }, 'linux')
  run('npm', ['install'], { cwd: '.' })
  expect(seen).toEqual({ command: 'npm', args: ['install'], shell: false })
})

describe('quiet', () => {
  test('captures stdout and prints it only when the command fails', () => {
    const write = jest.spyOn(process.stdout, 'write').mockImplementation(() => true)
    let stdio: SpawnSyncOptions['stdio']
    const ok = makeRunCommand((_c, _a, options) => {
      stdio = options.stdio
      return { status: 0, stdout: Buffer.from('Done. Now run: cd client') }
    }, 'linux')
    ok('npm', ['create'], { cwd: '.', quiet: true })
    expect(stdio).toEqual(['ignore', 'pipe', 'inherit'])
    expect(write).not.toHaveBeenCalled()
    const failing = makeRunCommand(
      () => ({ status: 1, stdout: Buffer.from('why it failed') }),
      'linux'
    )
    expect(() => failing('npm', ['create'], { cwd: '.', quiet: true })).toThrow(/command failed/)
    expect(write).toHaveBeenCalledWith('why it failed')
    write.mockRestore()
  })
})

test('makeCommandOutput returns trimmed stdout, or undefined when the command fails', () => {
  const read = makeCommandOutput(() => ({ status: 0, stdout: Buffer.from('1.22.22\n') }), 'linux')
  expect(read('yarn', ['--version'])).toBe('1.22.22')
  expect(makeCommandOutput(() => ({ status: 1 }), 'linux')('yarn', ['--version'])).toBeUndefined()
  const missing = makeCommandOutput(() => ({ status: null, error: new Error('ENOENT') }), 'linux')
  expect(missing('yarn', ['--version'])).toBeUndefined()
})
