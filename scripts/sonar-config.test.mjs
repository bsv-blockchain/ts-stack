import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { REPOSITORY_ROOT } from './repository-health.mjs'

const AUTOMATIC_CONFIG_PATH = join(REPOSITORY_ROOT, '.sonarcloud.properties')
const CI_CONFIG_PATH = join(REPOSITORY_ROOT, 'sonar-project.properties')
const PROJECTS_PATH = join(REPOSITORY_ROOT, 'governance/repository-health/projects.json')
const RUNTIME_COPIES_PATH = join(REPOSITORY_ROOT, 'governance/service-runtime-copy-policy.json')

function readProperty(source, key) {
  const prefix = `${key}=`
  // The CI file continues long lists over several lines.
  const line = source
    .replaceAll('\\\n', '')
    .split('\n')
    .find(candidate => candidate.startsWith(prefix))
  assert.ok(line, `${key} is missing`)
  return line.slice(prefix.length).split(',').filter(Boolean)
}

function patternMatchesPath(pattern, path) {
  const escaped = pattern
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replaceAll('**', '\u0000')
    .replaceAll('*', '[^/]*')
    .replaceAll('\u0000', '.*')
  return new RegExp(`^${escaped}$`).test(path)
}

test('Sonar Automatic Analysis excludes governed generated outputs but analyzes owned copies', () => {
  const config = readFileSync(AUTOMATIC_CONFIG_PATH, 'utf8')
  const registry = JSON.parse(readFileSync(PROJECTS_PATH, 'utf8'))
  const runtimeCopyPolicy = JSON.parse(readFileSync(RUNTIME_COPIES_PATH, 'utf8'))
  const issueExclusions = readProperty(config, 'sonar.exclusions')
  const duplicationExclusions = readProperty(config, 'sonar.cpd.exclusions')
  const trackedPaths = execFileSync('git', ['ls-files'], {
    cwd: REPOSITORY_ROOT,
    encoding: 'utf8'
  })
    .trim()
    .split('\n')
    .filter(Boolean)
  const synchronizedCopies = registry.generatedArtifacts.filter(artifact =>
    artifact.generator.startsWith('scripts/sync-service-')
  )
  const externallyGenerated = registry.generatedArtifacts.filter(
    artifact => !synchronizedCopies.includes(artifact)
  )

  for (const artifact of externallyGenerated) {
    const generatedPaths = trackedPaths.filter(path => patternMatchesPath(artifact.path, path))
    assert.notEqual(generatedPaths.length, 0, `generated boundary ${artifact.path} must own files`)
    for (const generatedPath of generatedPaths) {
      assert.ok(
        issueExclusions.some(pattern => patternMatchesPath(pattern, generatedPath)),
        `Sonar must exclude generated output ${generatedPath}`
      )
    }
  }
  for (const artifact of synchronizedCopies) {
    assert.ok(
      !issueExclusions.some(pattern => patternMatchesPath(pattern, artifact.path)),
      `Sonar must analyze synchronized owned source ${artifact.path}`
    )
    assert.ok(
      duplicationExclusions.includes(artifact.path),
      `Sonar must suppress only intentional duplication for ${artifact.path}`
    )
  }
  for (const copiedPath of runtimeCopyPolicy.copies.flatMap(copy => copy.synchronizedSources)) {
    assert.ok(
      !issueExclusions.some(pattern => patternMatchesPath(pattern, copiedPath)),
      `Sonar must analyze synchronized runtime source ${copiedPath}`
    )
    assert.ok(
      duplicationExclusions.some(pattern => patternMatchesPath(pattern, copiedPath)),
      `Sonar must suppress only intentional duplication for ${copiedPath}`
    )
  }

  assert.ok(
    !issueExclusions.some(pattern => pattern === '**/*.ts' || pattern === '**/docs-site/**'),
    'Automatic Analysis must not broadly exclude authored TypeScript or the docs site'
  )
})

// SonarJS 14.6 loses the syntax tree of a file whose string literal holds a
// lone surrogate escape (SonarSource JS-2753). Taint analysis can then miss
// results in that file. The scanner treats every file outside
// sonar.exclusions and sonar.test.inclusions as main code, so the four
// wallet-toolbox test-case modules below count as main code too. Keep the set
// closed until the vendor fix.
const KNOWN_SURROGATE_SOURCES = [
  'packages/sdk/src/overlay-tools/OutputProtocolJSON.ts',
  'packages/wallet/wallet-toolbox/src/storage/portable/Brc38PrivateDerivedTextVersionNode.case.ts',
  'packages/wallet/wallet-toolbox/src/storage/portable/Brc39OwnedBrowserEnvelope.browser.case.ts',
  'packages/wallet/wallet-toolbox/src/storage/snapshot/IdbSnapshotSyncProvenTxReqs.browser.case.ts',
  'packages/wallet/wallet-toolbox/src/storage/snapshot/PackedIdbSyncFieldSource.browser.case.ts'
]

test('CI analysis reads the Automatic Analysis scope', () => {
  const automatic = readFileSync(AUTOMATIC_CONFIG_PATH, 'utf8')
  const ci = readFileSync(CI_CONFIG_PATH, 'utf8')
  assert.deepEqual(readProperty(ci, 'sonar.sources'), ['.'])
  assert.deepEqual(
    readProperty(ci, 'sonar.cpd.exclusions'),
    readProperty(automatic, 'sonar.cpd.exclusions'),
    'both files must suppress the same intentional duplication'
  )
  const ciExclusions = readProperty(ci, 'sonar.exclusions')
  for (const pattern of readProperty(automatic, 'sonar.exclusions'))
    assert.ok(ciExclusions.includes(pattern), `CI analysis must also exclude ${pattern}`)
  const testPatterns = new Set(readProperty(ci, 'sonar.test.inclusions'))
  const automaticExclusions = new Set(readProperty(automatic, 'sonar.exclusions'))
  const allowed = [
    '**/node_modules/**',
    '**/dist/**',
    '**/coverage/**',
    '**/.pnpm-store/**',
    '**/package-lock.json',
    '**/pnpm-lock.yaml',
    '**/fixtures/**',
    '**/*.vectors.ts',
    '**/*.man.test.ts',
    '**/__test__/**',
    'packages/verifast/src/wasm/bdk-core.mjs',
    'packages/verifast/src/wasm/bdk-core.browser.mjs',
    'packages/verifast/src/wasm/bdk-core.umd.js'
  ]
  for (const pattern of ciExclusions)
    assert.ok(
      automaticExclusions.has(pattern) || testPatterns.has(pattern) || allowed.includes(pattern),
      `CI analysis must not narrow its scope with ${pattern}`
    )
  for (const key of [
    'sonar.issue.ignore.multicriteria',
    'sonar.issue.ignore.multicriteria.werrProtocolNames.resourceKey',
    'sonar.issue.ignore.multicriteria.curveSingletonAlias.resourceKey',
    'sonar.issue.ignore.multicriteria.curveSingletonReturn.resourceKey',
    'sonar.issue.ignore.multicriteria.scriptOpcodeDispatch.resourceKey'
  ])
    assert.deepEqual(readProperty(ci, key), readProperty(automatic, key))
})

test('no new analyzed main-code file holds a surrogate escape (SonarJS JS-2753)', () => {
  const ci = readFileSync(CI_CONFIG_PATH, 'utf8')
  // Exactly the scanner's own boundary: no pattern of this test may hide a file.
  const outside = [
    ...readProperty(ci, 'sonar.exclusions'),
    ...readProperty(ci, 'sonar.test.inclusions')
  ]
  // git grep finds the candidates quickly; the patterns then keep analyzed production files.
  let candidates = ''
  try {
    candidates = execFileSync(
      'git',
      [
        'grep',
        '-l',
        '-I',
        '-i',
        '-E',
        String.raw`\\u\{?d[89a-f][0-9a-f]{2}`,
        '--',
        '*.ts',
        '*.tsx',
        '*.js',
        '*.jsx',
        '*.mjs',
        '*.cjs',
        '*.mts',
        '*.cts'
      ],
      { cwd: REPOSITORY_ROOT, encoding: 'utf8' }
    )
  } catch (error) {
    // Exit status 1 means that no file matches.
    if (error.status !== 1) throw error
  }
  const affected = candidates
    .trim()
    .split('\n')
    .filter(Boolean)
    .filter(path => !outside.some(pattern => patternMatchesPath(pattern, path)))
    .sort()
  assert.deepEqual(
    affected,
    KNOWN_SURROGATE_SOURCES,
    'A surrogate escape in analyzed main code weakens Sonar taint analysis until ' +
      'JS-2753 is fixed. Build the code unit another way, or register the file in exception ' +
      'sonarjs-lone-surrogate-taint-gap after review.'
  )
})
