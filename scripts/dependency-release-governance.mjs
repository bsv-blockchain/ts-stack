#!/usr/bin/env node

import { pendingInitialEntries } from './release-changes.mjs'

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { fileURLToPath, pathToFileURL } from 'node:url'

const execFileAsync = promisify(execFile)
export const ROOT = fileURLToPath(new URL('..', import.meta.url))
const POLICY_PATH = path.join(ROOT, 'governance/dependency-release-policy.json')
const PROJECTS_PATH = path.join(ROOT, 'governance/repository-health/projects.json')
const EXCEPTIONS_PATH = path.join(ROOT, 'governance/repository-health/exceptions.json')
const RELEASE_NOTES_PATH = path.join(ROOT, 'governance/package-release-notes.json')
const REACT_HOST_PACKAGES = ['react', 'react-dom']
const DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies'
]
const IGNORED_DIRECTORIES = new Set(['.git', 'coverage', 'dist', 'node_modules', 'out'])
const DEPENDENCY_FILENAMES = new Set([
  'dependabot.yml',
  'go.mod',
  'go.sum',
  'package-lock.json',
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'pyproject.toml',
  'uv.lock'
])

const readJson = filePath => JSON.parse(fs.readFileSync(filePath, 'utf8'))
const stableValue = value => JSON.stringify(value)
const relative = filePath => path.relative(ROOT, filePath).split(path.sep).join('/')
const isNonEmptyString = value => typeof value === 'string' && value.trim().length > 0
const compareText = (left, right) => left.localeCompare(right)

function isDependencyChange(file) {
  const normalized = file.split(path.sep).join('/')
  const filename = path.posix.basename(normalized)
  if (DEPENDENCY_FILENAMES.has(filename)) return true
  if (filename === 'Dockerfile' || filename.startsWith('Dockerfile.')) return true
  return (
    normalized.startsWith('.github/workflows/') &&
    (normalized.endsWith('.yml') || normalized.endsWith('.yaml'))
  )
}

function walk(directory, callback) {
  if (!fs.existsSync(directory)) return
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (IGNORED_DIRECTORIES.has(entry.name)) continue
    const entryPath = path.join(directory, entry.name)
    if (entry.isDirectory()) walk(entryPath, callback)
    else if (entry.isFile()) callback(entryPath)
  }
}

function packageManifestPaths() {
  const manifests = [path.join(ROOT, 'package.json')]
  for (const directory of ['apps', 'conformance', 'docs-site', 'infra', 'packages', 'tools']) {
    walk(path.join(ROOT, directory), filePath => {
      if (path.basename(filePath) === 'package.json') manifests.push(filePath)
    })
  }
  return [...new Set(manifests)].sort(compareText)
}

function parseOverrideEntry(line) {
  if (!line.startsWith('  ') || line.startsWith('   ')) return undefined
  const entry = line.slice(2)
  const separator = entry.indexOf(':')
  if (separator < 1) return undefined
  const rawSelector = entry.slice(0, separator).trim()
  const value = entry.slice(separator + 1).trim()
  if (value === '') return undefined
  const quote = rawSelector[0]
  const quoted =
    rawSelector.length >= 2 && (quote === "'" || quote === '"') && rawSelector.at(-1) === quote
  return {
    selector: quoted ? rawSelector.slice(1, -1) : rawSelector,
    value
  }
}

export function parsePnpmOverrides(source) {
  const overrides = []
  let inside = false
  for (const line of source.split(/\r?\n/)) {
    if (line === 'overrides:') {
      inside = true
      continue
    }
    if (!inside) continue
    if (line.trim() !== '' && !line.startsWith(' ')) break
    const override = parseOverrideEntry(line)
    if (override !== undefined) overrides.push(override)
  }
  return overrides
}

export function collectOverrides(root = ROOT) {
  const entries = []
  const workspacePath = path.join(root, 'pnpm-workspace.yaml')
  for (const override of parsePnpmOverrides(fs.readFileSync(workspacePath, 'utf8'))) {
    entries.push({ source: 'pnpm-workspace.yaml', ...override })
  }
  for (const manifestPath of packageManifestPaths()) {
    const manifest = readJson(manifestPath)
    for (const [selector, value] of Object.entries(manifest.overrides ?? {})) {
      entries.push({ source: relative(manifestPath), selector, value })
    }
  }
  return entries.sort((left, right) =>
    `${left.source}\0${left.selector}`.localeCompare(`${right.source}\0${right.selector}`)
  )
}

function registrationKey(entry) {
  return `${entry.source}\0${entry.selector}\0${stableValue(entry.value)}`
}

// Keep this early policy check dependency-free: CI runs it before installation.
// The repository uses block lists for exclude-paths; GitHub rejects any pattern
// containing '..', including otherwise valid parent-relative filesystem paths.
export function validateDependabotExclusions(source) {
  const errors = []
  let blockIndent = null
  for (const [index, line] of source.split('\n').entries()) {
    const content = line.trimStart().split('#', 1)[0].trimEnd()
    if (content.length === 0) continue
    const indent = line.length - line.trimStart().length
    if (content === 'exclude-paths:') {
      blockIndent = indent
      continue
    }
    if (blockIndent === null) continue
    if (indent <= blockIndent) {
      blockIndent = null
      continue
    }
    if (content.startsWith('- ') && content.includes('..')) {
      errors.push(`Dependabot exclude-paths line ${index + 1} must not contain '..'`)
    }
  }
  return errors
}

// Trimmed lines nested under one top-level multi-ecosystem group.
function multiEcosystemGroupLines(dependabot, group) {
  const lines = dependabot.split(/^updates:/m)[0].split('\n')
  const start = lines.indexOf(`  ${group}:`)
  if (start < 0) return undefined
  const end = lines.findIndex((line, index) => index > start && /^ {0,2}\S/.test(line))
  return lines.slice(start + 1, end < 0 ? undefined : end).map(line => line.trim())
}

// The grouped schedule and the lockfile refresh that joins its pull request
// must agree, or the refresh silently stops finding the pull request.
export function validateRoutineSchedule(routine, dependabot, refreshWorkflow) {
  const errors = []
  const group = routine.multiEcosystemGroup
  const block = multiEcosystemGroupLines(dependabot, group)
  if (block === undefined) {
    errors.push(`Dependabot does not define multi-ecosystem group ${group}`)
  } else {
    for (const [key, value] of Object.entries(routine.schedule)) {
      const accepted = new Set([`${key}: ${value}`, `${key}: '${value}'`, `${key}: "${value}"`])
      if (!block.some(line => accepted.has(line))) {
        errors.push(`Dependabot ${group} schedule must set ${key}: ${value}`)
      }
    }
  }
  for (const [, referenced] of dependabot.matchAll(/multi-ecosystem-group:\s*(\S+)/g)) {
    if (referenced !== group)
      errors.push(`Dependabot update references unknown group ${referenced}`)
  }

  const refresh = routine.lockfileRefresh
  for (const fragment of [
    refresh.command,
    refresh.commitSubject,
    `dependabot-${group.replaceAll('-', '_')}-`,
    String.raw`the \"${group}\" group`,
    'permissions: {}',
    'persist-credentials: false'
  ]) {
    if (!refreshWorkflow.includes(fragment)) {
      errors.push(`${refresh.workflow} must contain ${JSON.stringify(fragment)}`)
    }
  }
  if (/pull_request_target/.test(refreshWorkflow)) {
    errors.push(`${refresh.workflow} must not run on pull_request_target`)
  }
  return errors
}

// Security-update groups only take effect while the repository's automated
// security-update pull requests are enabled; keep the config matching that.
export function validateSecurityUpdateGroups(securityUpdates, dependabot) {
  const groups = (dependabot.match(/applies-to:\s*security-updates/g) ?? []).length
  if (securityUpdates.automatedPullRequests === false) {
    return groups > 0
      ? ['Dependabot security-update groups are inert while automated security PRs are disabled']
      : []
  }
  return groups < 2
    ? ['Dependabot must group immediate root and infrastructure npm security updates']
    : []
}

function validateRoutinePolicy(policy, errors) {
  const dependabot = fs.readFileSync(
    path.join(ROOT, policy.routineUpdates.dependabotConfig),
    'utf8'
  )
  errors.push(
    ...validateDependabotExclusions(dependabot),
    ...validateRoutineSchedule(
      policy.routineUpdates,
      dependabot,
      fs.readFileSync(path.join(ROOT, policy.routineUpdates.lockfileRefresh.workflow), 'utf8')
    )
  )
  if (!/open-pull-requests-limit:\s*1/.test(dependabot)) {
    errors.push('Dependabot routine version PR concurrency must be one')
  }
  errors.push(...validateSecurityUpdateGroups(policy.routineUpdates.securityUpdates, dependabot))
  if ((dependabot.match(/dependency-name:\s*['"]?@bsv\/\*/g) ?? []).length < 2) {
    errors.push('Dependabot must leave first-party @bsv/* updates to release synchronization')
  }
}

function validateEvidenceTemplate(policy, errors) {
  const evidence = policy.dependencyPullRequestEvidence
  const template = fs.readFileSync(path.join(ROOT, evidence.template), 'utf8')
  if (!template.includes(`## ${evidence.heading}`)) {
    errors.push(`${evidence.template} must contain ## ${evidence.heading}`)
  }
  for (const field of evidence.requiredFields) {
    if (!template.includes(`${field}:`)) {
      errors.push(`${evidence.template} must require dependency evidence field ${field}`)
    }
  }
}

function validateFirstParty(policy, projects, errors) {
  const projectPolicy = projects.dependencyAutomation?.firstParty
  for (const field of [
    'pattern',
    'owner',
    'dependabotPolicy',
    'updateMechanism',
    'releaseWorkflow',
    'verification'
  ]) {
    if (policy.firstParty[field] !== projectPolicy?.[field]) {
      errors.push(`first-party ${field} differs from repository project ownership`)
    }
  }
  if (!isNonEmptyString(policy.firstParty.publicationHold)) {
    errors.push('first-party publicationHold must explain source candidate ownership')
  }
}

function validateOverrideRegistry(policy, exceptions, errors) {
  const actual = collectOverrides()
  const actualKeys = new Set(actual.map(registrationKey))
  const registeredKeys = new Set(policy.overrideRegistry.map(registrationKey))
  for (const entry of actual) {
    if (!registeredKeys.has(registrationKey(entry))) {
      errors.push(
        `unregistered override ${entry.source} ${entry.selector}=${stableValue(entry.value)}`
      )
    }
  }
  for (const entry of policy.overrideRegistry) {
    if (!actualKeys.has(registrationKey(entry))) {
      errors.push(`stale override registration ${entry.source} ${entry.selector}`)
    }
  }

  const byId = new Map(exceptions.exceptions.map(exception => [exception.id, exception]))
  for (const registration of policy.overrideRegistry) {
    validateOverrideException(registration, byId, policy.owner, errors)
  }
  const review = policy.overrideRemovalReview
  if (
    review?.reviewedAt !== policy.lastReviewed ||
    review?.retainedCount !== actual.length ||
    !isNonEmptyString(review?.method) ||
    !isNonEmptyString(review?.result) ||
    !isNonEmptyString(review?.nextReview)
  ) {
    errors.push('overrideRemovalReview must record the current complete removal rehearsal')
  }
}

function dispositionMatches(disposition, declaration) {
  return (
    disposition.dependency === declaration.name &&
    (disposition.field === undefined || disposition.field === declaration.field) &&
    (disposition.manifest === undefined || disposition.manifest === declaration.manifest) &&
    (disposition.manifestPrefix === undefined ||
      declaration.manifest.startsWith(disposition.manifestPrefix)) &&
    (disposition.declared === undefined || disposition.declared === declaration.declared) &&
    (disposition.declaredPrefix === undefined ||
      declaration.declared.startsWith(disposition.declaredPrefix))
  )
}

function validateDirectInventoryPolicy(policy, errors) {
  const inventory = policy.directLatestInventory
  if (
    !Number.isSafeInteger(inventory.releaseAgeReminderMinutes) ||
    inventory.releaseAgeReminderMinutes < 1
  ) {
    errors.push('directLatestInventory.releaseAgeReminderMinutes must be positive')
  }
  const classifications = new Set(inventory.classifications)
  const declarations = dependencyDeclarations()
  for (const disposition of inventory.dispositions ?? []) {
    for (const field of [
      'dependency',
      'classification',
      'rationale',
      'owner',
      'reviewBy',
      'removeWhen'
    ]) {
      if (!isNonEmptyString(disposition[field])) {
        errors.push(`dependency disposition must define ${field}`)
      }
    }
    if (!classifications.has(disposition.classification)) {
      errors.push(`unknown dependency disposition classification ${disposition.classification}`)
    }
    if (!declarations.some(declaration => dispositionMatches(disposition, declaration))) {
      errors.push(`stale dependency disposition for ${disposition.dependency}`)
    }
  }
}

function validateOverrideException(registration, exceptionsById, owner, errors) {
  const exception = exceptionsById.get(registration.exceptionId)
  if (exception?.category !== 'override') {
    errors.push(
      `${registration.source} ${registration.selector} references missing override exception ${registration.exceptionId}`
    )
    return
  }
  if (exception.owner !== owner) errors.push(`${exception.id} must be owned by ${owner}`)
  const hasExternalEvidence = (exception.evidence ?? []).some(
    item =>
      item.startsWith('https://github.com/') &&
      item !== 'https://github.com/bsv-blockchain/ts-stack/issues/324'
  )
  if (!hasExternalEvidence) {
    errors.push(`${exception.id} must include an upstream or advisory link`)
  }
  if (!isNonEmptyString(exception.removeWhen)) {
    errors.push(`${exception.id} must define a removal test`)
  }
}

function validateScheduledVerification(policy, errors) {
  const scheduled = policy.scheduledVerification
  const workflow = fs.readFileSync(path.join(ROOT, scheduled.workflow), 'utf8')
  for (const fragment of [
    `cron: '${scheduled.schedule}'`,
    'dependency-release-governance.mjs check',
    'dependency-release-governance.mjs inventory',
    'dependency-release-governance.mjs verify-published',
    'npm audit signatures',
    'docker pull',
    'pnpm install --frozen-lockfile --ignore-scripts',
    'docs:facts:check'
  ]) {
    if (!workflow.includes(fragment)) {
      errors.push(`${scheduled.workflow} must contain ${JSON.stringify(fragment)}`)
    }
  }
  // Publication is OIDC trusted publishing from release.yaml. This workflow
  // must never require classic npm auth env vars or setup-node registry config.
  for (const forbidden of ['NODE_AUTH_TOKEN', 'NPM_TOKEN', 'registry-url:', 'always-auth:']) {
    if (new RegExp(`^\\s*${forbidden.replace(':', '\\s*:')}.*$`, 'm').test(workflow)) {
      errors.push(`${scheduled.workflow} must not configure ${JSON.stringify(forbidden)}`)
    }
  }
}

export function validateDependencyReleaseGovernance(root = ROOT) {
  if (root !== ROOT) throw new Error('alternate roots are not supported')
  const policy = readJson(POLICY_PATH)
  const projects = readJson(PROJECTS_PATH)
  const exceptions = readJson(EXCEPTIONS_PATH)
  const errors = []
  if (policy.schemaVersion !== 1) errors.push('dependency release policy schemaVersion must be 1')
  if (!isNonEmptyString(policy.owner)) errors.push('dependency release policy must define owner')
  validateRoutinePolicy(policy, errors)
  validateEvidenceTemplate(policy, errors)
  validateFirstParty(policy, projects, errors)
  validateDirectInventoryPolicy(policy, errors)
  validateOverrideRegistry(policy, exceptions, errors)
  validateScheduledVerification(policy, errors)
  return errors
}

function dependencyDeclarations() {
  const declarations = []
  for (const manifestPath of packageManifestPaths()) {
    const manifest = readJson(manifestPath)
    for (const field of DEPENDENCY_FIELDS) {
      for (const [name, declared] of Object.entries(manifest[field] ?? {})) {
        declarations.push({
          project: manifest.name,
          manifest: relative(manifestPath),
          field,
          name,
          declared
        })
      }
    }
  }
  return declarations
}

export function isRegistryNotFound(error) {
  if (error?.code !== 1 || error.killed || error.signal || typeof error.stdout !== 'string')
    return false
  try {
    return JSON.parse(error?.stdout)?.error?.code === 'E404'
  } catch {
    return false
  }
}

async function npmView(name, fields, allowUnpublished = false) {
  let stdout
  try {
    ;({ stdout } = await execFileAsync(
      'npm',
      ['view', `${name}@latest`, ...fields, '--json', '--registry', 'https://registry.npmjs.org'],
      {
        cwd: ROOT,
        encoding: 'utf8',
        maxBuffer: 4 * 1024 * 1024,
        timeout: 60_000
      }
    ))
  } catch (error) {
    if (allowUnpublished && isRegistryNotFound(error)) return { registryNotFound: true }
    throw error
  }
  return JSON.parse(stdout)
}

async function mapWithConcurrency(items, limit, operation) {
  const results = Array.from({ length: items.length })
  // Share a lazy queue: each worker claims one index, then awaits its result
  // before claiming another. The concurrency limit never starts all work at once.
  const queue = items.entries()
  async function worker() {
    for await (const [index, item] of queue) results[index] = await operation(item)
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length || 1) }, worker))
  return results
}

function declaredMajor(value) {
  const match = /(?:^|npm:[^@]+@)[~^<>=\s]*(\d+)\./.exec(String(value))
  return match ? Number(match[1]) : undefined
}

function releaseAgeMinutes(publishedAt, now) {
  if (!publishedAt) return undefined
  const milliseconds = now.getTime() - new Date(publishedAt).getTime()
  return Number.isFinite(milliseconds) ? Math.floor(milliseconds / 60_000) : undefined
}

export function classifyDirectDependency(declaration, registry, policy, now = new Date()) {
  if (declaration.name.startsWith('@bsv/')) return 'first-party-release-held'
  const disposition = (policy.directLatestInventory.dispositions ?? []).find(candidate =>
    dispositionMatches(candidate, declaration)
  )
  if (disposition) return disposition.classification

  const declared = declaredMajor(declaration.declared)
  const latest = declaredMajor(registry.latest)
  if (registry.latest && !String(declaration.declared).includes(registry.latest)) {
    const age = releaseAgeMinutes(registry.publishedAt, now)
    if (
      age !== undefined &&
      age >= 0 &&
      age < policy.directLatestInventory.releaseAgeReminderMinutes
    ) {
      return 'release-age-advisory'
    }
  }
  if (declared !== undefined && latest !== undefined && declared < latest) {
    return 'major-migration'
  }
  if (registry.latest && !String(declaration.declared).includes(registry.latest)) {
    return 'compatible-update'
  }
  return 'current'
}

export async function createDirectLatestInventory(now = new Date()) {
  const policy = readJson(POLICY_PATH)
  const declarations = dependencyDeclarations()
  const names = [...new Set(declarations.map(item => item.name))].sort(compareText)
  const metadata = await mapWithConcurrency(names, 8, async name => {
    try {
      const latest = await npmView(name, ['name', 'version', 'time'])
      return {
        name,
        latest: latest.version,
        publishedAt: latest.time?.[latest.version],
        queryStatus: 'ok'
      }
    } catch (error) {
      return { name, queryStatus: 'unavailable', error: String(error.message).slice(0, 500) }
    }
  })
  const byName = new Map(metadata.map(item => [item.name, item]))
  const rows = declarations.map(declaration => {
    const registry = byName.get(declaration.name)
    return {
      ...declaration,
      latest: registry.latest,
      latestPublishedAt: registry.publishedAt,
      classification: classifyDirectDependency(declaration, registry, policy, now)
    }
  })
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    declarations: rows,
    registryQueries: metadata
  }
}

function isInitialReleaseRecord(entry) {
  return (
    entry.publishedVersion === '0.0.0' ||
    (entry.publishedVersion === null && entry.releaseType === 'initial')
  )
}

function publishedBaselines(notes) {
  const result = new Map()
  for (const entry of notes.entries ?? []) {
    result.set(
      entry.name,
      entry.publishedVersion !== undefined
        ? entry.publishedVersion
        : (entry.published ?? entry.baselineVersion)
    )
  }
  return result
}

function publishedStatus(source, latest, baseline) {
  if (baseline === null) return 'diverged'
  if (source === latest) return 'current'
  if (baseline === latest) return 'first-party-release-held'
  return 'diverged'
}

export async function verifyPublishedPackages() {
  const projects = readJson(PROJECTS_PATH).projects.filter(
    project => project.release === 'npm-oidc'
  )
  const notes = readJson(RELEASE_NOTES_PATH)
  notes.entries.push(...pendingInitialEntries(ROOT).values())
  const baselines = publishedBaselines(notes)
  const initialNames = new Set(
    notes.entries.filter(isInitialReleaseRecord).map(entry => entry.name)
  )
  const packages = await mapWithConcurrency(projects, 8, async project => {
    const manifest = readJson(path.join(ROOT, project.path, 'package.json'))
    const baseline = baselines.get(project.name)
    const metadata = await npmView(
      project.name,
      [
        'name',
        'version',
        'dist.integrity',
        'dist.attestations',
        'gitHead',
        'peerDependencies',
        'peerDependenciesMeta'
      ],
      initialNames.has(project.name)
    )
    if (metadata.registryNotFound === true) {
      return {
        name: project.name,
        sourceVersion: manifest.version,
        publishedLatest: null,
        recordedPublishedBaseline: baseline,
        status: 'first-party-initial-release-held',
        registryNotFound: true
      }
    }
    const latest = metadata.version
    const source = manifest.version
    return {
      name: project.name,
      sourceVersion: source,
      publishedLatest: latest,
      recordedPublishedBaseline: baseline,
      status: publishedStatus(source, latest, baseline),
      integrity: metadata['dist.integrity'],
      provenance:
        metadata['dist.attestations']?.provenance?.predicateType ===
        'https://slsa.dev/provenance/v1',
      provenanceUrl: metadata['dist.attestations']?.url,
      gitHead: metadata.gitHead,
      reactHostPeers: Object.fromEntries(
        REACT_HOST_PACKAGES.filter(
          name =>
            metadata.peerDependencies?.[name] !== undefined &&
            metadata.peerDependenciesMeta?.[name]?.optional !== true
        ).map(name => [name, metadata.peerDependencies[name]])
      )
    }
  })
  const errors = []
  for (const item of packages) {
    if (item.status === 'first-party-initial-release-held') continue
    if (item.status === 'diverged') {
      errors.push(
        `${item.name} source ${item.sourceVersion}, npm latest ${item.publishedLatest}, and recorded baseline ${item.recordedPublishedBaseline} diverge`
      )
    }
    if (!item.integrity)
      errors.push(`${item.name}@${item.publishedLatest} has no registry integrity`)
    if (!item.provenance) {
      errors.push(`${item.name}@${item.publishedLatest} has no SLSA provenance attestation`)
    }
  }
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    packages,
    heldCandidates: packages
      .filter(item =>
        ['first-party-release-held', 'first-party-initial-release-held'].includes(item.status)
      )
      .map(item => `${item.name}@${item.sourceVersion}`),
    errors
  }
}

function deploymentImageReference(line) {
  let content = line.trim()
  if (content.startsWith('- ')) content = content.slice(2).trimStart()
  if (!content.startsWith('image:')) return undefined
  let value = content.slice('image:'.length).trim()
  const quote = value[0]
  if (quote === "'" || quote === '"') {
    if (value.at(-1) !== quote) return undefined
    value = value.slice(1, -1)
  }
  if (/\s/.test(value)) return undefined
  const separator = value.lastIndexOf('@sha256:')
  if (separator < 1) return undefined
  const digest = value.slice(separator + '@sha256:'.length)
  if (digest.length !== 64 || !/^[0-9a-f]+$/.test(digest)) return undefined
  return value
}

export function immutableDeploymentImages() {
  const references = new Set()
  for (const root of [
    path.join(ROOT, 'infra/overlay-server/deploy'),
    path.join(ROOT, 'infra/wab/deploy'),
    path.join(ROOT, 'infra/wallet-infra/guides/kube_samples')
  ]) {
    walk(root, filePath => {
      if (!/\.ya?ml$/.test(filePath)) return
      for (const line of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
        const reference = deploymentImageReference(line)
        if (reference !== undefined) references.add(reference)
      }
    })
  }
  return [...references].sort(compareText)
}

export function validatePullRequestEvidence(body, changedFiles, policy = readJson(POLICY_PATH)) {
  const dependencyChanges = changedFiles.filter(isDependencyChange)
  if (dependencyChanges.length === 0) return []
  const errors = []
  const evidence = policy.dependencyPullRequestEvidence
  const heading = `## ${evidence.heading}`
  const start = body.indexOf(heading)
  if (start === -1) return [`Dependency changes require the ${heading} section`]
  const section = body.slice(start, body.indexOf('\n## ', start + heading.length) || undefined)
  const lines = section.split(/\r?\n/)
  for (const field of evidence.requiredFields) {
    const prefix = `- ${field}:`
    const line = lines.find(item => item.startsWith(prefix))
    const value = line?.slice(prefix.length).trim()
    if (value === undefined || /^(?:n\/a|none|todo|tbd|-|\[fill)/i.test(value)) {
      errors.push(`Dependency evidence must complete ${field}`)
    }
  }
  return errors
}

export function isAutomationPullRequest({ actor = '', authorLogin = '', authorType = '' } = {}) {
  if (authorType.toLowerCase() === 'bot') return true
  return [actor, authorLogin].some(identity => /(?:\[bot\]|-bot)$/i.test(identity))
}

async function gitChangedFiles(base, head) {
  const { stdout } = await execFileAsync('git', ['diff', '--name-only', `${base}...${head}`], {
    cwd: ROOT,
    encoding: 'utf8'
  })
  return stdout.split(/\r?\n/).filter(Boolean).filter(isDependencyChange)
}

async function writeReport(filePath, report) {
  const value = `${JSON.stringify(report, null, 2)}\n`
  if (filePath) fs.writeFileSync(path.resolve(filePath), value)
  else process.stdout.write(value)
}

function argumentValue(args, name) {
  const index = args.indexOf(name)
  return index === -1 ? undefined : args[index + 1]
}

function checkGovernance() {
  const errors = validateDependencyReleaseGovernance()
  if (errors.length > 0) throw new Error(errors.join('\n'))
  console.log(
    `Dependency and release governance passed (${collectOverrides().length} overrides registered).`
  )
}

// Model an application's declared React host explicitly. Otherwise npm can
// select React through a broader transitive styling peer before it sees the
// published package's narrower peer contract.
function publishedReactHostPeers(item) {
  const peers = item.reactHostPeers ?? {}
  const dependencies = {}
  for (const name of REACT_HOST_PACKAGES) {
    if (!Object.hasOwn(peers, name)) continue
    const range = peers[name]
    if (
      typeof range !== 'string' ||
      !/^[\d*xX<>=^~][\dA-Za-z*.<>=^~|+ -]{0,127}$/.test(range.trim())
    ) {
      throw new Error(`Published install report contains an invalid ${name} peer range`)
    }
    dependencies[name] = range
  }
  return dependencies
}

export function publishedInstallContexts(
  report,
  expectedNames = readJson(PROJECTS_PATH)
    .projects.filter(project => project.release === 'npm-oidc')
    .map(project => project.name),
  initialReleaseEntries = [
    ...readJson(RELEASE_NOTES_PATH).entries.filter(isInitialReleaseRecord),
    ...pendingInitialEntries(ROOT).values()
  ]
) {
  if (
    report?.schemaVersion !== 1 ||
    !Array.isArray(report.errors) ||
    report.errors.length !== 0 ||
    !Array.isArray(report.packages) ||
    report.packages.length !== expectedNames.length
  ) {
    throw new Error('Published install requires a complete successful verification report')
  }
  const expected = new Set(expectedNames)
  const initialReleases = new Map(
    initialReleaseEntries
      .filter(entry => typeof entry === 'string' || isInitialReleaseRecord(entry))
      .map(entry =>
        typeof entry === 'string' ? [entry, '0.0.0'] : [entry.name, entry.publishedVersion]
      )
  )
  const seen = new Set()
  const exactVersion =
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
  const packages = [...report.packages].sort((left, right) =>
    compareText(left?.name ?? '', right?.name ?? '')
  )
  return packages
    .map((item, index) => {
      if (
        typeof item?.name !== 'string' ||
        !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(item.name) ||
        item.name.length > 214 ||
        !expected.has(item.name) ||
        seen.has(item.name)
      ) {
        throw new Error('Published install report contains an invalid or duplicate package')
      }
      seen.add(item.name)
      if (item.status === 'first-party-initial-release-held') {
        if (
          !initialReleases.has(item.name) ||
          item.recordedPublishedBaseline !== initialReleases.get(item.name) ||
          item.registryNotFound !== true ||
          item.publishedLatest !== null ||
          typeof item.sourceVersion !== 'string' ||
          !exactVersion.test(item.sourceVersion) ||
          item.sourceVersion === '0.0.0' ||
          item.integrity !== undefined ||
          item.provenance !== undefined
        ) {
          throw new Error(
            'Initial publication hold requires a matching unpublished baseline and registry absence'
          )
        }
        return null
      }
      if (
        typeof item.publishedLatest !== 'string' ||
        item.publishedLatest.length > 100 ||
        !exactVersion.test(item.publishedLatest) ||
        !isNonEmptyString(item.integrity) ||
        item.provenance !== true ||
        !['current', 'first-party-release-held'].includes(item.status)
      ) {
        throw new Error('Published install report contains an invalid or duplicate package')
      }
      return {
        name: item.name,
        version: item.publishedLatest,
        directory: `${String(index).padStart(2, '0')}-${item.name.replace(/^@/, '').replace('/', '-')}`,
        manifest: {
          name: 'ts-stack-published-verification',
          private: true,
          dependencies: { ...publishedReactHostPeers(item), [item.name]: item.publishedLatest }
        }
      }
    })
    .filter(item => item !== null)
}

async function preparePublishedInstall(args) {
  const reportPath = argumentValue(args, '--report')
  const directory = argumentValue(args, '--directory')
  if (!reportPath || !directory) {
    throw new Error('prepare-published-install requires --report and --directory')
  }
  const report = readJson(path.resolve(reportPath))
  const contexts = publishedInstallContexts(report)
  const installPath = path.resolve(directory)
  // A fresh directory prevents stale locks from being mistaken for this report.
  fs.mkdirSync(installPath)
  await mapWithConcurrency(contexts, 1, async context => {
    const contextPath = path.join(installPath, context.directory)
    fs.mkdirSync(contextPath)
    fs.writeFileSync(
      path.join(contextPath, 'package.json'),
      `${JSON.stringify(context.manifest, null, 2)}\n`
    )
    await execFileAsync(
      'npm',
      [
        'install',
        '--package-lock-only',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--package-lock=true'
      ],
      { cwd: contextPath, encoding: 'utf8', timeout: 5 * 60_000 }
    )
  })
  // Admit the context inventory only after every ordinary peer resolution passes.
  fs.writeFileSync(
    path.join(installPath, 'contexts.json'),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        contexts: contexts.map(({ name, version, directory: contextDirectory }) => ({
          name,
          version,
          directory: contextDirectory
        }))
      },
      null,
      2
    )}\n`
  )
  console.log(`Prepared ${contexts.length} isolated locked published-package contexts.`)
}

async function verifyPublished(args) {
  const report = await verifyPublishedPackages()
  await writeReport(argumentValue(args, '--output'), report)
  if (report.errors.length > 0) throw new Error(report.errors.join('\n'))
}

async function verifyPullRequestEvidence(args) {
  const base = argumentValue(args, '--base')
  const head = argumentValue(args, '--head')
  if (!base || !head) throw new Error('pr-evidence requires --base and --head')
  const changedFiles = await gitChangedFiles(base, head)
  if (
    isAutomationPullRequest({
      actor: process.env.PR_ACTOR,
      authorLogin: process.env.PR_AUTHOR_LOGIN,
      authorType: process.env.PR_AUTHOR_TYPE
    })
  ) {
    console.log('Dependency evidence is advisory and skipped for automated pull requests.')
    return
  }
  const errors = validatePullRequestEvidence(process.env.PR_BODY ?? '', changedFiles)
  if (errors.length > 0) {
    for (const error of errors) console.warn(`::warning title=Dependency evidence::${error}`)
    console.warn(`Dependency evidence is advisory. Changed: ${changedFiles.join(', ')}`)
    return
  }
  console.log(
    changedFiles.length === 0
      ? 'No dependency evidence required.'
      : `Dependency evidence passed for ${changedFiles.length} changed dependency file(s).`
  )
}

const commandHandlers = new Map([
  ['check', async () => checkGovernance()],
  [
    'inventory',
    async args =>
      await writeReport(argumentValue(args, '--output'), await createDirectLatestInventory())
  ],
  ['verify-published', verifyPublished],
  ['prepare-published-install', preparePublishedInstall],
  [
    'image-refs',
    async args =>
      await writeReport(argumentValue(args, '--output'), {
        schemaVersion: 1,
        generatedAt: new Date().toISOString(),
        images: immutableDeploymentImages()
      })
  ],
  ['pr-evidence', verifyPullRequestEvidence]
])

async function main(args) {
  const command = args[0] ?? 'check'
  const handler = commandHandlers.get(command)
  if (handler === undefined) {
    throw new Error(`Unknown command ${command}`)
  }
  await handler(args)
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main(process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
