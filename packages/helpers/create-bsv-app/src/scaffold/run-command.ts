// src/scaffold/run-command.ts
import { spawnSync, type SpawnSyncOptions } from 'node:child_process'
import type { RunCommand } from './base-scaffolder.js'

export interface SpawnResult {
  status: number | null
  error?: Error
  stdout?: Buffer | string | null
}
export type SpawnSyncFn = (
  command: string,
  args: string[],
  options: SpawnSyncOptions
) => SpawnResult

// args cmd.exe passes through unquoted; anything else is double-quoted
const PLAIN_ARG = /^[\w@.,/:=+-]+$/

function windowsArg(arg: string): string {
  if (PLAIN_ARG.test(arg)) return arg
  // inside quotes cmd.exe still expands %VAR% and a " would end the quoting
  if (/["%]/.test(arg)) throw new Error(`unsupported character in command argument: ${arg}`)
  // a backslash run before the closing quote would escape it (CommandLineToArgvW), so double it
  let end = arg.length
  while (end > 0 && arg[end - 1] === '\\') end--
  return `"${arg}${arg.slice(end)}"`
}

/**
 * The spawn call for `command args` on `platform`. npm/pnpm/yarn/npx/bun are .cmd shims on
 * Windows and need a shell; the shell gets one quoted command line, since `shell: true` with an
 * args array is deprecated (DEP0190).
 */
function spawnCall(
  command: string,
  args: string[],
  platform: NodeJS.Platform
): { command: string; args: string[]; shell: boolean } {
  if (platform !== 'win32') return { command, args, shell: false }
  return { command: [command, ...args].map(windowsArg).join(' '), args: [], shell: true }
}

export function makeRunCommand(
  spawn: SpawnSyncFn,
  platform: NodeJS.Platform = process.platform
): RunCommand {
  return (command, args, opts) => {
    const call = spawnCall(command, args, platform)
    const res = spawn(call.command, call.args, {
      cwd: opts.cwd,
      // stdin is NOT inherited: clack-based generators (e.g. create-vite) fall back to
      // their non-interactive defaults with the flags we pass, instead of prompting on the
      // TTY. A prompt here would block (or be cancelled), throw, and abort the rest of
      // scaffolding. stdout/stderr stay inherited so the user still sees progress; a quiet
      // command's stdout is captured and shown only if it fails.
      stdio: ['ignore', opts.quiet === true ? 'pipe' : 'inherit', 'inherit'],
      shell: call.shell
    })
    if (res.error != null) throw res.error
    if (res.status !== 0) {
      if (opts.quiet === true && res.stdout != null) process.stdout.write(res.stdout.toString())
      throw new Error(`command failed (${String(res.status)}): ${command} ${args.join(' ')}`)
    }
  }
}

/** Reads a command's trimmed stdout; undefined when it is missing or fails. */
export function makeCommandOutput(
  spawn: SpawnSyncFn,
  platform: NodeJS.Platform = process.platform
): (command: string, args: string[]) => string | undefined {
  return (command, args) => {
    const call = spawnCall(command, args, platform)
    const res = spawn(call.command, call.args, {
      stdio: ['ignore', 'pipe', 'ignore'],
      shell: call.shell
    })
    if (res.error != null || res.status !== 0 || res.stdout == null) return undefined
    return res.stdout.toString().trim()
  }
}

export const defaultRunCommand: RunCommand = makeRunCommand((command, args, options) =>
  spawnSync(command, args, options)
)

export const commandOutput = makeCommandOutput((command, args, options) =>
  spawnSync(command, args, options)
)
