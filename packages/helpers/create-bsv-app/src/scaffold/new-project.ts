// src/scaffold/new-project.ts
import { existsSync, readdirSync, mkdirSync, rmdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { ProjectConfig, Layout, PulledCapability } from '../config/model.js'

type BeforeInstall = (report: {
  pulled: PulledCapability[]
  dependencyChanges: DependencyChange[]
}) => void
import { layoutOf, targetFolder } from '../config/model.js'
import { planPlacement, writeFiles, type TargetKey } from '../engine.js'
import { resolveCapabilities } from '../registry.js'
import { renderAgentsMd } from '../agents-md.js'
import {
  manifestFromConfig,
  writeProjectManifest,
  MANIFEST_FILE
} from '../config/project-manifest.js'
import { scaffolderFor, type RunCommand } from './base-scaffolder.js'
import { defaultRunCommand } from './run-command.js'
import { applyCapabilityDeps, type DependencyChange } from './package-json.js'
import type { Capability, CapabilityContext } from '../types.js'
import { assembleAndWrite } from './base-app.js'
import { getStarter } from '../starters.js'
import { scaffoldRepositoryStarter } from './repository.js'
import { writeRootRunner } from './root-runner.js'
import { installProject } from './install.js'
import { renderReadme } from './readme.js'
import { readUtf8FileIfExists, writeUtf8FileAtomic } from '../file-system.js'

// Entries that don't count against an "empty" target dir:
// - .git: a fresh `git init` (or cloned empty repo) is a common pre-scaffold step.
// - bsv-scaffold.json: the spec a new project can be reproduced from; rewritten at the end.
const IGNORED_WHEN_EMPTY = new Set(['.git', MANIFEST_FILE])

/** Throws unless `dir` is missing or holds only entries a new project may scaffold over. */
export function ensureEmpty(dir: string): void {
  if (!existsSync(dir)) return
  const blocking = readdirSync(dir).filter(e => !IGNORED_WHEN_EMPTY.has(e))
  if (blocking.length > 0) {
    throw new Error(
      `target directory is not empty: ${dir} — new projects scaffold into an empty directory ` +
        `(an existing .git or ${MANIFEST_FILE} is allowed). To extend an existing project, run in add mode ` +
        '("mode": "add" / --mode add); to scaffold fresh, clear the directory or target an empty --dir.'
    )
  }
}

// Client and server stay independently installable/deployable. A tiny root
// runner is added for generated full-stack projects so one command can run both.
function scaffoldFrameworks(
  config: ProjectConfig,
  targetDir: string,
  runCommand: RunCommand
): void {
  const opts = { packageManager: config.packageManager, runCommand }
  const { frontend: fe, backend: be } = config.stack
  if (fe != null)
    scaffolderFor('react').scaffold(
      { kind: 'frontend', target: fe },
      join(targetDir, targetFolder(config, 'client')),
      opts
    )
  if (be != null) {
    // A server at the project root is the project, so it takes the project's name (not the folder's, e.g. ".").
    const folder = targetFolder(config, 'server')
    scaffolderFor('express').scaffold({ kind: 'backend', target: be }, join(targetDir, folder), {
      ...opts,
      name: folder === '' ? config.name : basename(folder)
    })
  }
}

const escapeHtml = (text: string): string =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')

// create-vite titles the page after its folder ("client"); use the project name.
function setPageTitle(config: ProjectConfig, targetDir: string): void {
  if (config.stack.frontend == null) return
  const file = join(targetDir, targetFolder(config, 'client'), 'index.html')
  const html = readUtf8FileIfExists(file)
  if (html === undefined) return
  writeUtf8FileAtomic(
    file,
    html.replace(/<title>[^<]*<\/title>/, () => `<title>${escapeHtml(config.name)}</title>`)
  )
}

function resolveClientDir(
  layout: Layout,
  targetDir: string,
  config: ProjectConfig
): string | undefined {
  if (layout === 'monorepo' || layout === 'frontend-only')
    return join(targetDir, targetFolder(config, 'client'))
  return undefined
}

function resolveServerDir(
  layout: Layout,
  targetDir: string,
  config: ProjectConfig
): string | undefined {
  if (layout === 'monorepo' || layout === 'backend-only')
    return join(targetDir, targetFolder(config, 'server'))
  return undefined
}

// Prefix for a target's written paths: '' at the root, else '<folder>/'.
function targetPrefix(config: ProjectConfig, t: 'client' | 'server'): string {
  const folder = targetFolder(config, t)
  return folder === '' ? '' : `${folder}/`
}

function writeBaseAppGlue(
  config: ProjectConfig,
  layout: Layout,
  caps: Capability[],
  targetDir: string
): string[] {
  if (!config.glue || layout === 'none') return []
  const ctx: CapabilityContext = {
    name: config.name,
    network: config.network,
    bsvDir: config.bsvDir,
    stack: config.stack,
    layout
  }
  const clientDir = resolveClientDir(layout, targetDir, config)
  const serverDir = resolveServerDir(layout, targetDir, config)
  const r = assembleAndWrite(caps, ctx, { clientDir, serverDir })
  const cp = targetPrefix(config, 'client')
  const sp = targetPrefix(config, 'server')
  return [...r.client.map(p => cp + p), ...r.server.map(p => sp + p)]
}

export function scaffoldNewProject(
  config: ProjectConfig,
  targetDir: string,
  deps: { runCommand?: RunCommand; beforeInstall?: BeforeInstall } = {}
): {
  written: string[]
  deps: Record<TargetKey, Record<string, string>>
  dependencyChanges: DependencyChange[]
} {
  const runCommand = deps.runCommand ?? defaultRunCommand
  if (getStarter(config.starter) === undefined)
    throw new Error(`unknown starter: ${config.starter}`)

  ensureEmpty(targetDir)
  const created = !existsSync(targetDir)
  mkdirSync(targetDir, { recursive: true })
  try {
    return scaffoldInto(config, targetDir, runCommand, deps.beforeInstall)
  } catch (error) {
    // a failed generator (e.g. create-vite) leaves nothing behind in a folder this run made
    if (created && readdirSync(targetDir).length === 0) rmdirSync(targetDir)
    throw error
  }
}

function scaffoldInto(
  config: ProjectConfig,
  targetDir: string,
  runCommand: RunCommand,
  beforeInstall: BeforeInstall | undefined
): {
  written: string[]
  deps: Record<TargetKey, Record<string, string>>
  dependencyChanges: DependencyChange[]
} {
  const layout = layoutOf(config.stack)
  const starter = getStarter(config.starter)
  if (starter === undefined) throw new Error(`unknown starter: ${config.starter}`)
  if (starter.kind === 'repository') {
    const source = scaffoldRepositoryStarter(starter, targetDir, runCommand)
    const manifest = manifestFromConfig(config, source)
    writeProjectManifest(targetDir, manifest)
    installProject(config, targetDir, runCommand, () =>
      beforeInstall?.({ pulled: [], dependencyChanges: [] })
    )
    return {
      written: [MANIFEST_FILE],
      deps: { root: {}, client: {}, server: {} },
      dependencyChanges: []
    }
  }

  scaffoldFrameworks(config, targetDir, runCommand)
  setPageTitle(config, targetDir)
  const rootRunner =
    layout === 'monorepo' ? writeRootRunner(config.name, targetDir, config.packageManager) : []

  const caps = resolveCapabilities(config.capabilities, { layout })
  const placement = planPlacement(config, caps)
  const util = writeFiles(placement.utilFiles, targetDir, { force: false })
  const glue = writeFiles(placement.glueFiles, targetDir, { force: true })
  // README.md replaces create-vite's stock one in a frontend-only project (the client is the root).
  const agents = writeFiles(
    [
      { path: 'AGENTS.md', content: renderAgentsMd(config, caps) },
      { path: 'README.md', content: renderReadme(config, caps) }
    ],
    targetDir,
    { force: true }
  )
  const baseAppGlue = writeBaseAppGlue(config, layout, caps, targetDir)
  const written: string[] = [
    ...util.written,
    ...glue.written,
    ...agents.written,
    ...rootRunner,
    ...baseAppGlue
  ]

  writeProjectManifest(targetDir, {
    ...manifestFromConfig(config, { id: starter.id, kind: 'generated' }),
    capabilities: caps.map(c => c.id)
  })
  written.push(MANIFEST_FILE)
  const dependencyChanges = applyCapabilityDeps(targetDir, config, placement.deps)
  installProject(config, targetDir, runCommand, () =>
    beforeInstall?.({ pulled: config.pulled ?? [], dependencyChanges })
  )

  return { written, deps: placement.deps, dependencyChanges }
}
