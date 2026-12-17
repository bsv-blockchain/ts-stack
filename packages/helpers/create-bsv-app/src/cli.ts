import { basename, resolve } from 'node:path'
import type { ProjectConfig, PackageManager } from './config/model.js'
import { readValidManifest, type ProjectManifest } from './config/project-manifest.js'
import { detectExistingProject } from './config/detect.js'
import { readConfigFile } from './config/file.js'
import {
  draftToConfigInput,
  resolveDraft,
  seedDraft,
  type ConfigDraft,
  type SeededDraft
} from './config/draft.js'
import type { RunCommand } from './scaffold/base-scaffolder.js'
import type { ConfigProvider } from './prompts.js'
import {
  applyConfig,
  formatDependencyChanges,
  pendingBsvUpgrades,
  type BeforeInstall,
  type InstallReport,
  type RunResult
} from './pipeline.js'
import {
  ConfigError,
  formatConfigError,
  requestedCapabilityIds,
  resolveBsvDir,
  unknownConfigKeys,
  resolveConfig,
  resolveDir,
  resolveMode
} from './config/validate.js'
import { formatPulledNotice } from './config/requires.js'
import { getStarter } from './starters.js'
import { ensureEmpty } from './scaffold/new-project.js'

export type StartUi = (opts: {
  existing: ProjectManifest | null
  targetDir: string
  flags?: ConfigDraft
  runCommand?: RunCommand
  upgradeBsvDeps?: boolean
}) => Promise<RunResult>

export interface CliArgs {
  dir?: string
  file?: string
  yes: boolean
  force: boolean
  ui: boolean
  /** Raise owned @bsv packages across a major in add mode without asking. */
  upgradeBsvDeps: boolean
  draft: ConfigDraft
}

export const CLI_HELP = `Usage: create-bsv-app [new|add] [directory] [options]

Create a new BSV application or add capabilities to an existing project.
Without a directory, an interactive new project goes in a folder named after it.

Options:
  --dir <path>                 Target directory
  --file <path>                Read configuration from a JSON file
  --mode <new|add>             Set the scaffold mode
  --name <name>                Set the project name
  --starter <name>             Select a registered starter
  --frontend <react|none>      Select the frontend
  --backend <express|none>     Select the backend
  --variant <name>             Select the frontend variant
  --bsv-dir <path>             Set the generated BSV module directory
  --capabilities <names>       Add comma-separated BSV capabilities
  --package-manager <name>     Use npm, pnpm, yarn, or bun
  --network <main|test|ttn>    Select the BSV network
  --yes                        Resolve from flags without prompting
  --force                      Overwrite conflicting generated files
  --upgrade-bsv-deps           In add mode, raise @bsv packages to the major the
                               generated code needs (left and reported otherwise)
  --ui                         Open the browser-based configurator
  --glue | --no-glue          Enable or disable integration glue
  --install | --skip-install  Enable or disable dependency installation
  -h, --help                   Show this help
`

type ValueFlagHandler = (args: CliArgs, value: string | undefined) => void
type BooleanFlagHandler = (args: CliArgs) => void

const VALUE_FLAGS: Record<string, ValueFlagHandler> = {
  '--dir': (args, v) => {
    args.dir = v
  },
  '--file': (args, v) => {
    args.file = v
  },
  '--mode': (args, v) => {
    if (v !== 'new' && v !== 'add') throw new ConfigError('--mode must be new or add')
    args.draft.mode = v
  },
  '--name': (args, v) => {
    args.draft.name = v
  },
  '--starter': (args, v) => {
    if (v == null || getStarter(v) === undefined)
      throw new ConfigError(`unknown starter: ${String(v)}`)
    args.draft.starter = v
  },
  '--frontend': (args, v) => {
    if (v !== 'react' && v !== 'none') throw new ConfigError('--frontend must be react or none')
    args.draft.frontend = v
  },
  '--backend': (args, v) => {
    if (v !== 'express' && v !== 'none') throw new ConfigError('--backend must be express or none')
    args.draft.backend = v
  },
  '--variant': (args, v) => {
    args.draft.frontendVariant = v
  },
  '--bsv-dir': (args, v) => {
    args.draft.bsvDir = v
  },
  '--capabilities': (args, v) => {
    args.draft.capabilities = (v ?? '')
      .split(',')
      .map(id => id.trim())
      .filter(Boolean)
  },
  '--package-manager': (args, v) => {
    if (!['npm', 'pnpm', 'yarn', 'bun'].includes(v ?? ''))
      throw new ConfigError('--package-manager must be npm, pnpm, yarn, or bun')
    args.draft.packageManager = v as PackageManager
  },
  '--network': (args, v) => {
    if (v !== 'main' && v !== 'test' && v !== 'ttn')
      throw new ConfigError('--network must be main, test, or ttn')
    args.draft.network = v
  }
}

const BOOLEAN_FLAGS: Record<string, BooleanFlagHandler> = {
  '--yes': args => {
    args.yes = true
  },
  '--force': args => {
    args.force = true
  },
  '--ui': args => {
    args.ui = true
  },
  '--upgrade-bsv-deps': args => {
    args.upgradeBsvDeps = true
  },
  '--glue': args => {
    args.draft.glue = true
  },
  '--no-glue': args => {
    args.draft.glue = false
  },
  '--install': args => {
    args.draft.install = true
  },
  '--skip-install': args => {
    args.draft.install = false
  }
}

function assignModeOrTarget(args: CliArgs, token: string): void {
  if (token === 'new' || token === 'add') {
    if (args.draft.mode !== undefined && args.draft.mode !== token)
      throw new ConfigError('conflicting mode arguments')
    args.draft.mode = token
    return
  }
  if (token.startsWith('--')) throw new ConfigError(`unknown option: ${token}`)
  if (args.dir !== undefined) throw new ConfigError(`unexpected argument: ${token}`)
  args.dir = token
}

function consumeArgument(args: CliArgs, argv: string[], index: number): number {
  const token = argv[index]
  const valueHandler = VALUE_FLAGS[token]
  if (valueHandler !== undefined) {
    const value = argv[index + 1]
    if (value === undefined || value.startsWith('--'))
      throw new ConfigError(`${token} requires a value`)
    valueHandler(args, value)
    return 2
  }

  const booleanHandler = BOOLEAN_FLAGS[token]
  if (booleanHandler !== undefined) {
    booleanHandler(args)
    return 1
  }

  assignModeOrTarget(args, token)
  return 1
}

export function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { yes: false, force: false, ui: false, upgradeBsvDeps: false, draft: {} }
  let i = 0
  while (i < argv.length) i += consumeArgument(args, argv, i)
  return args
}

function existingProject(targetDir: string): ProjectManifest | null {
  return readValidManifest(targetDir) ?? detectExistingProject(targetDir)
}

/** Defaults the project name to the target directory's name unless `--name` is given. */
function withDefaultName(flags: ConfigDraft, targetDir: string): ConfigDraft {
  return flags.name === undefined ? { ...flags, name: basename(resolve(targetDir)) } : { ...flags }
}

function flagsWithDefaultName(
  args: CliArgs,
  existing: ProjectManifest | null,
  targetDir: string
): ConfigDraft {
  const mode = args.draft.mode ?? (existing == null ? 'new' : 'add')
  return mode === 'new' ? withDefaultName(args.draft, targetDir) : { ...args.draft }
}

/** Prints a non-fatal warning; main() sends it to stderr. */
export type Warn = (message: string) => void

// config key each flag sets, in help order; --mode is the one flag that overrides the file
const FILE_KEY_FLAGS: Array<[keyof ConfigDraft, string, (value: unknown) => string]> = [
  ['name', 'name', () => '--name'],
  ['starter', 'starter', () => '--starter'],
  ['frontend', 'stack', () => '--frontend'],
  ['backend', 'stack', () => '--backend'],
  ['frontendVariant', 'stack', () => '--variant'],
  ['bsvDir', 'bsvDir', () => '--bsv-dir'],
  ['capabilities', 'capabilities', () => '--capabilities'],
  ['glue', 'glue', v => (v === false ? '--no-glue' : '--glue')],
  ['install', 'install', v => (v === false ? '--skip-install' : '--install')],
  ['packageManager', 'packageManager', () => '--package-manager'],
  ['network', 'network', () => '--network']
]

function ignoredFileFlags(draft: ConfigDraft): Array<{ name: string; key: string }> {
  return FILE_KEY_FLAGS.filter(([field]) => draft[field] !== undefined).map(
    ([field, key, name]) => ({ name: name(draft[field]), key })
  )
}

/**
 * The `--file` door. Config flags other than `--mode` are ignored, with a warning each, as are
 * unknown keys. In add mode, every key the file leaves unset comes from the project's
 * manifest, through `seedDraft` as for the other doors, and its capabilities are merged into the
 * recorded ones; keys the file sets win. Only a manifest counts, since `--file` is the way round a
 * layout that detection cannot infer.
 */
function resolveFileConfig(file: string, args: CliArgs, warn: Warn): ProjectConfig {
  const input = readConfigFile(file)
  const opts = { overrideMode: args.draft.mode }
  if (input === null || typeof input !== 'object' || Array.isArray(input))
    return resolveConfig(input, opts) // throws the governed error
  const raw = input as Record<string, unknown>
  for (const flag of ignoredFileFlags(args.draft))
    warn(`${flag.name} is ignored: --file is authoritative (set "${flag.key}" in the file)`)
  for (const key of unknownConfigKeys(raw)) warn(`unknown key in the --file config: "${key}"`)
  const manifest =
    resolveMode(raw, opts.overrideMode) === 'add'
      ? readValidManifest(args.dir ?? resolveDir(raw))
      : null
  if (manifest === null) return resolveConfig(raw, opts)
  const seeded = draftToConfigInput(
    seedDraft(manifest, { mode: 'add', capabilities: requestedCapabilityIds(raw) })
  )
  const fromManifest = Object.fromEntries(
    Object.entries(seeded).filter(([key, value]) => value !== undefined && !(key in raw))
  )
  return resolveConfig({ ...raw, ...fromManifest, capabilities: seeded.capabilities }, opts)
}

const NO_STACK =
  'a new project needs at least a frontend or a backend: pass --starter full-stack (or --frontend react --backend express)'

// --yes has no prompt defaults to fall back on, so a stackless new draft names the flags to pass
function stackedDraft(draft: SeededDraft): SeededDraft {
  const stackless =
    draft.mode === 'new' &&
    draft.starter === 'custom' &&
    draft.frontend !== 'react' &&
    draft.backend !== 'express'
  if (stackless) throw new ConfigError(NO_STACK)
  return draft
}

// with no directory given, an interactive new project goes in a folder named after it
function interactiveTarget(args: CliArgs, config: ProjectConfig): string {
  if (args.dir !== undefined) return args.dir
  return config.mode === 'new' ? config.name : config.dir
}

async function resolveCliConfig(
  args: CliArgs,
  targetDir: string,
  provider: ConfigProvider | undefined,
  warn: Warn
): Promise<ProjectConfig> {
  if (args.file !== undefined) return resolveFileConfig(args.file, args, warn)

  const existing = existingProject(targetDir)
  if (args.yes)
    return resolveDraft(
      stackedDraft(seedDraft(existing, flagsWithDefaultName(args, existing, targetDir)))
    )
  if (provider === undefined) throw new Error('interactive run requires a config provider')
  // fail before the questions, not after them, when a new project cannot go where asked
  if (args.dir !== undefined && existing == null && args.draft.mode !== 'add') ensureEmpty(args.dir)
  // ask before a cross-major raise, unless the flag already said yes
  const majorUpgrades = args.upgradeBsvDeps
    ? undefined
    : (config: ProjectConfig) => pendingBsvUpgrades(config, interactiveTarget(args, config))
  const checkName =
    args.dir === undefined
      ? (name: string) => {
          if (name.trim().length === 0) throw new ConfigError('name is required')
          ensureEmpty(name.trim())
        }
      : undefined
  return await provider({ existing, flags: args.draft, majorUpgrades, checkName })
}

/** Pulled-notice lines for the run summary; prompts and `--ui` show them before generating. */
export function summaryNotice(argv: string[], result: Pick<RunResult, 'pulled'>): string[] {
  const args = parseArgs(argv)
  const prompted = !args.yes && args.file === undefined
  return args.ui || prompted ? [] : formatPulledNotice(result.pulled)
}

function reportLines(argv: string[], report: InstallReport): string[] {
  const lines = summaryNotice(argv, report)
  if (report.dependencyChanges.length > 0)
    lines.push(
      '\nDependency ranges:',
      ...formatDependencyChanges(report.dependencyChanges).map(line => `  ${line}`)
    )
  return lines
}

export async function run(
  argv: string[],
  provider?: ConfigProvider,
  deps?: {
    runCommand?: RunCommand
    startUi?: StartUi
    beforeInstall?: BeforeInstall
    warn?: Warn
  }
): Promise<RunResult> {
  const args = parseArgs(argv)
  const initialTargetDir = args.dir ?? '.'

  if (args.ui) {
    // the form cannot correct these flag values, so fail before starting it, as --yes would
    const flagInput = draftToConfigInput(args.draft)
    requestedCapabilityIds(flagInput)
    resolveBsvDir(flagInput)
    const existing = existingProject(initialTargetDir)
    const startUi =
      deps?.startUi ??
      (async (o: {
        existing: ProjectManifest | null
        targetDir: string
        flags?: ConfigDraft
        runCommand?: RunCommand
        upgradeBsvDeps?: boolean
      }) => {
        return await (await import('./ui/ui-server.js')).runUi(o)
      })
    return await startUi({
      existing,
      targetDir: initialTargetDir,
      // the page can switch to either mode, so the name defaults as for --yes in new mode
      flags: withDefaultName(args.draft, initialTargetDir),
      runCommand: deps?.runCommand,
      upgradeBsvDeps: args.upgradeBsvDeps
    })
  }

  const resolved = await resolveCliConfig(
    args,
    initialTargetDir,
    provider,
    deps?.warn ?? (() => {})
  )
  const config = args.upgradeBsvDeps ? { ...resolved, upgradeBsvDeps: true } : resolved
  const prompted = !args.yes && args.file === undefined
  const targetDir = prompted ? interactiveTarget(args, config) : (args.dir ?? config.dir)
  return applyConfig(config, targetDir, {
    runCommand: deps?.runCommand,
    force: args.force,
    beforeInstall: deps?.beforeInstall
  })
}

function fileListLines(res: RunResult): string[] {
  const overwritten = res.overwritten ?? []
  const groups: Array<[string, string[]]> = [
    ['Written:', res.written.filter(path => !overwritten.includes(path))],
    ['Overwritten:', overwritten],
    ['Skipped (already present; pass --force to overwrite):', res.skipped],
    [
      'Legacy wiring (re-exports the hook from the 1.3.0 provider file; AGENTS.md says how to migrate):',
      res.legacy ?? []
    ]
  ]
  return groups
    .filter(([, paths]) => paths.length > 0)
    .flatMap(([title, paths]) => [title, ...paths.map(path => `  ${path}`)])
}

// no `cd .`: a run in the current directory needs no cd step
function nextSteps(res: RunResult): string[] {
  const steps = resolve(res.targetDir) === process.cwd() ? [] : [`cd ${res.targetDir}`]
  if (getStarter(res.starter ?? '')?.kind === 'repository')
    return [...steps, 'Follow the starter README for its development commands.']
  if (res.installed === false && res.installCommand !== undefined) steps.push(res.installCommand)
  steps.push(`${res.packageManager ?? 'npm'} run dev`)
  if (res.needsApiUrl === true)
    steps.push("Before a production build, set VITE_API_URL to your API's HTTPS URL.")
  return steps
}

/** Where main() prints, and the run it calls; tests replace them. */
export interface MainIo {
  log: (line: string) => void
  error: (line: string) => void
  run: typeof run
}

const DEFAULT_IO: MainIo = {
  log: line => console.log(line),
  error: line => console.error(line),
  run
}

/** The whole CLI: runs `argv`, prints the summary, and resolves to the process exit code. */
export async function main(
  argv: string[],
  provider?: ConfigProvider,
  io: MainIo = DEFAULT_IO
): Promise<number> {
  const { log } = io
  if (argv.includes('--help') || argv.includes('-h')) {
    log(CLI_HELP)
    return 0
  }
  try {
    // shown before install too, so a failed install cannot hide them
    let reported = false
    const beforeInstall: BeforeInstall = report => {
      reported = true
      for (const line of reportLines(argv, report)) log(line)
    }
    const warn: Warn = message => io.error(`Warning: ${message}`)
    const res = await io.run(argv, provider, { beforeInstall, warn })
    const scaffolded = res.mode !== 'add' && res.skipped.length === 0 && res.written.length > 0
    log(
      `\n${scaffolded ? 'Scaffolded' : 'Updated'} ${res.targetDir} (${res.written.length} file(s) written).`
    )
    for (const line of fileListLines(res)) log(line)
    if (!reported) for (const line of reportLines(argv, res)) log(line)
    if (res.installed === false) {
      log(
        '\nDependencies were not installed. Run your package manager install command before starting.'
      )
    } else if (res.installed === true) {
      log('\nDependencies installed.')
    }
    log(
      `\nNext:\n${nextSteps(res)
        .map(step => `  ${step}`)
        .join('\n')}`
    )
    log(
      '\nSee the generated README/AGENTS.md when present and bsv-scaffold.json for exact provenance.'
    )
    return 0
  } catch (err) {
    io.error(formatConfigError(err))
    return 1
  }
}

/** Runs main() for the bin and sets process.exitCode from it. */
export function start(argv: string[], provider?: ConfigProvider): void {
  void main(argv, provider).then(code => {
    process.exitCode = code
  })
}
