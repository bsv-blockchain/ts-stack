import type { Mode, ProjectConfig, PulledCapability } from './config/model.js'
import { layoutOf } from './config/model.js'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { FileSpec } from './types.js'
import type { TargetKey, WriteResult } from './engine.js'
import { writeFiles, planPlacement, layoutHasRole } from './engine.js'
import { resolveCapabilities } from './registry.js'
import { renderAgentsMd } from './agents-md.js'
import {
  manifestFromConfig,
  writeProjectManifest,
  MANIFEST_FILE
} from './config/project-manifest.js'
import { scaffoldNewProject } from './scaffold/new-project.js'
import { applyCapabilityDeps, type DependencyChange } from './scaffold/package-json.js'
import { OWNED_PACKAGES } from './capabilities/versions.js'
import { LEGACY_HOOKS } from './capabilities/wallet-connect.js'
import type { RunCommand } from './scaffold/base-scaffolder.js'
import { defaultRunCommand } from './scaffold/run-command.js'
import { installProject } from './scaffold/install.js'
import { getStarter } from './starters.js'

export interface RunResult {
  mode?: Mode
  targetDir: string
  deps: Record<TargetKey, Record<string, string>>
  written: string[]
  skipped: string[]
  /** Paths in `written` that replaced an existing file (add mode). */
  overwritten?: string[]
  /** Hook files written as re-exports from older provider files that still own the hooks (add mode). */
  legacy?: string[]
  /** The client's generated config.ts reads VITE_API_URL, which a production build needs. */
  needsApiUrl?: boolean
  dependencyChanges: DependencyChange[]
  /** Capabilities added because a selected one requires them. */
  pulled: PulledCapability[]
  installed?: boolean
  /** The command a skipped install leaves to run from the project root (new generated projects). */
  installCommand?: string
  packageManager?: ProjectConfig['packageManager']
  starter?: string
}

/** What a run reports before installing, so a failed install cannot hide it. */
export interface InstallReport {
  pulled: PulledCapability[]
  dependencyChanges: DependencyChange[]
}
export type BeforeInstall = (report: InstallReport) => void

// A kept provider file that still exports its hook gets a re-exporting hook file, so pages share its context.
function legacyHookFiles(
  specs: FileSpec[],
  targetDir: string
): { specs: FileSpec[]; legacy: string[] } {
  const legacy: string[] = []
  const out = specs.map(spec => {
    const entry = LEGACY_HOOKS.find(h => spec.path.endsWith(`/${h.hook}`))
    if (entry == null) return spec
    const provider = join(targetDir, dirname(spec.path), entry.provider)
    if (!existsSync(provider) || !entry.exported.test(readFileSync(provider, 'utf8'))) return spec
    legacy.push(spec.path)
    return { path: spec.path, content: entry.shim }
  })
  return { specs: out, legacy }
}

export function addCapabilities(
  config: ProjectConfig,
  targetDir: string,
  opts: { force: boolean; runCommand?: RunCommand; beforeInstall?: BeforeInstall }
): {
  deps: Record<TargetKey, Record<string, string>>
  dependencyChanges: DependencyChange[]
} & WriteResult & { legacy: string[] } {
  const caps = resolveCapabilities(config.capabilities, { layout: layoutOf(config.stack) })
  const placement = planPlacement(config, caps)
  // --force overwrites the provider files too, so only a kept provider needs the re-export
  const { specs: utilFiles, legacy } = opts.force
    ? { specs: placement.utilFiles, legacy: [] }
    : legacyHookFiles(placement.utilFiles, targetDir)
  const util = writeFiles(utilFiles, targetDir, { force: opts.force })
  const glue = writeFiles(placement.glueFiles, targetDir, { force: true })
  const agents = writeFiles(
    [
      {
        path: 'AGENTS.md',
        content: renderAgentsMd(config, caps, { targetDir, legacyHooks: legacy.length > 0 })
      }
    ],
    targetDir,
    { force: true }
  )
  writeProjectManifest(targetDir, {
    ...manifestFromConfig(config),
    capabilities: caps.map(c => c.id)
  })
  const dependencyChanges = applyCapabilityDeps(targetDir, config, placement.deps, {
    upgradeOwned: config.upgradeBsvDeps === true
  })
  installProject(config, targetDir, opts.runCommand ?? defaultRunCommand, () =>
    opts.beforeInstall?.({ pulled: config.pulled ?? [], dependencyChanges })
  )
  return {
    deps: placement.deps,
    dependencyChanges,
    written: [...util.written, ...glue.written, ...agents.written, MANIFEST_FILE],
    skipped: util.skipped,
    // AGENTS.md and the manifest are always regenerated, so only capability files count
    overwritten: [...util.overwritten, ...glue.overwritten],
    legacy
  }
}

// a generated full-stack project installs both apps through its root runner
function skippedInstallCommand(config: ProjectConfig): string | undefined {
  if (config.install || getStarter(config.starter)?.kind === 'repository') return undefined
  const pm = config.packageManager
  return layoutOf(config.stack) === 'monorepo' ? `${pm} run install:apps` : `${pm} install`
}

// wallet-connect writes the client's config.ts, which reads VITE_API_URL
function needsApiUrl(config: ProjectConfig): boolean {
  const layout = layoutOf(config.stack)
  return (
    layoutHasRole(layout, 'client') &&
    resolveCapabilities(config.capabilities, { layout }).some(c => c.id === 'wallet-connect')
  )
}

export function applyConfig(
  config: ProjectConfig,
  targetDir: string,
  opts: { runCommand?: RunCommand; force?: boolean; beforeInstall?: BeforeInstall }
): RunResult {
  if (config.mode === 'new') {
    const r = scaffoldNewProject(config, targetDir, {
      runCommand: opts.runCommand,
      beforeInstall: opts.beforeInstall
    })
    return {
      mode: 'new',
      targetDir,
      deps: r.deps,
      written: r.written,
      skipped: [],
      dependencyChanges: r.dependencyChanges,
      pulled: config.pulled ?? [],
      installed: config.install,
      installCommand: skippedInstallCommand(config),
      needsApiUrl: needsApiUrl(config),
      packageManager: config.packageManager,
      starter: config.starter
    }
  }
  const r = addCapabilities(config, targetDir, {
    force: opts.force ?? false,
    runCommand: opts.runCommand,
    beforeInstall: opts.beforeInstall
  })
  return {
    mode: 'add',
    targetDir,
    deps: r.deps,
    written: r.written,
    skipped: r.skipped,
    overwritten: r.overwritten,
    legacy: r.legacy,
    needsApiUrl: needsApiUrl(config),
    dependencyChanges: r.dependencyChanges,
    pulled: config.pulled ?? [],
    installed: config.install,
    packageManager: config.packageManager,
    starter: config.starter
  }
}

/** An owned package left below the major the generated code needs. */
function isHeldBsvUpgrade(change: DependencyChange): boolean {
  return change.reason === 'majorUpgrade' && OWNED_PACKAGES.has(change.name)
}

/** Owned packages an add-mode run without `upgradeBsvDeps` would leave below a capability's major. */
export function pendingBsvUpgrades(config: ProjectConfig, targetDir: string): DependencyChange[] {
  if (config.mode !== 'add') return []
  const caps = resolveCapabilities(config.capabilities, { layout: layoutOf(config.stack) })
  const { deps } = planPlacement(config, caps)
  return applyCapabilityDeps(targetDir, config, deps, { dryRun: true }).filter(isHeldBsvUpgrade)
}

const MANUAL_FIX: Record<NonNullable<DependencyChange['reason']>, string> = {
  devDependency: 'it is a devDependency, move it to dependencies manually',
  unparseable: 'check it manually',
  majorUpgrade: 'check it manually (major upgrade)'
}

function manualFix(change: DependencyChange): string {
  return MANUAL_FIX[change.reason ?? 'unparseable']
}

function leftLine(c: DependencyChange): string {
  if (isHeldBsvUpgrade(c))
    return `${c.target}: ${c.name} is "${c.from}" — warning: the generated code needs ${c.to}, a major upgrade; re-run with --upgrade-bsv-deps to raise it, or raise it yourself`
  return `${c.target}: ${c.name} is "${c.from}" — needs ${c.to}, ${manualFix(c)}`
}

/** One human-readable line per dependency change, for the CLI. */
export function formatDependencyChanges(changes: DependencyChange[]): string[] {
  return changes.map(c =>
    c.action === 'raised' ? `${c.target}: ${c.name} ${c.from} → ${c.to}` : leftLine(c)
  )
}
