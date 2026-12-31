import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { nextVersion } from './release-changes.mjs'
import * as release from './package-release-artifacts.mjs'

const record = {
  name: '@bsv/tool',
  publishedVersion: '3.0.2',
  releaseType: 'minor',
  summary: 'New provider options.',
  migration: 'No migration.'
}
const pkg = { name: record.name, version: '3.1.0', integrity: 'sha512-match' }
const manifest = {
  selection: { includePublished: false, filter: null, requestedPackages: [], artifactCount: 1 },
  packages: [pkg]
}
const ledger = { entries: [record, { ...record, name: '@bsv/deferred' }] }
const matched = async () => ({ ...pkg, published: true })
const plan = [{ name: pkg.name, currentVersion: pkg.version, version: pkg.version }]

test('record the verified cascade only, keep the migration and advance the next release', async () => {
  const result = await release.reconciledLedger(ledger, manifest, matched)
  assert.deepEqual(result.entries[0], { ...record, publishedVersion: '3.1.0', releaseType: 'none' })
  assert.deepEqual(result.entries[1], ledger.entries[1])
  assert.equal(record.publishedVersion, '3.0.2')
  assert.equal(
    nextVersion({ ...result.entries[0], currentVersion: pkg.version, impact: 'minor' }),
    '3.2.0'
  )
  assert.deepEqual(await release.reconciledLedger(result, manifest, matched), result)
})

test('a partial cascade, mismatched registry record or downgrade cannot advance the ledger', async () => {
  for (const mismatch of [
    { published: false },
    { integrity: 'sha512-other' },
    { version: '3.2.0' },
    { name: 'other' }
  ]) {
    await assert.rejects(
      release.reconciledLedger(ledger, manifest, async () => ({
        ...(await matched()),
        ...mismatch
      })),
      /registry/
    )
  }
  for (const selection of [
    { includePublished: true },
    { filter: './packages/sdk' },
    { requestedPackages: ['@bsv/tool'] },
    { artifactCount: 2 }
  ]) {
    await assert.rejects(
      release.reconciledLedger(
        ledger,
        { ...manifest, selection: { ...manifest.selection, ...selection } },
        matched
      ),
      /cascade/
    )
  }
  for (const entries of [[], [record, record], [{ ...record, publishedVersion: '4.0.0' }]]) {
    await assert.rejects(release.reconciledLedger({ entries }, manifest, matched), /baseline/)
  }
  assert.equal(record.publishedVersion, '3.0.2')
})

test('do not consume a change file for a target already on npm, even a same-version candidate', async () => {
  await assert.rejects(release.requireUnpublishedPlan(plan, matched), /already published/)
  await assert.rejects(
    release.requireUnpublishedPlan(plan, async () => {
      throw new Error('registry offline')
    }),
    /offline/
  )
  await release.requireUnpublishedPlan(plan, async () => ({ published: false }))
})

test('pin only the image commit, including when only the ledger changes', () => {
  const workflow = readFileSync(
    new URL('../.github/workflows/release.yaml', import.meta.url),
    'utf8'
  )
  const sync = workflow.slice(
    workflow.indexOf('  sync-versions:'),
    workflow.indexOf('  # Cascade releases')
  )
  assert.match(
    sync,
    /if: needs\.publish\.result == 'success' && needs\.prepare\.outputs\.mode == 'cascade'/
  )
  const order = [
    'reconcile "$MANIFEST"',
    'pnpm docs:packages',
    'git add pnpm-lock.yaml',
    'image-sha=$(git rev-parse HEAD)',
    'git add governance/package-release-notes.json docs/reference/package-api-migrations.md',
    'git push --force-with-lease'
  ]
  let at = -1
  for (const marker of order) {
    const found = sync.indexOf(marker)
    assert.ok(found > at, marker)
    at = found
  }
  assert.match(sync, /source-sha=\$\{\{ steps\.sync\.outputs\.image-sha \}\}/)
  const versions = readFileSync(
    new URL('../.github/workflows/version-packages.yml', import.meta.url),
    'utf8'
  )
  assert.match(
    versions,
    /node scripts\/package-release-artifacts\.mjs check-plan[\s\S]+pnpm changes:version/
  )
})
