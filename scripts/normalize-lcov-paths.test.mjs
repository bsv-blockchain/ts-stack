import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const command = fileURLToPath(new URL('./normalize-lcov-paths.mjs', import.meta.url))

test('canonicalizes package and sibling source paths without changing coverage counts', () => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'lcov-paths-')))
  try {
    const report = join(directory, 'lcov.info')
    const entries = [
      ['src/local.ts', 'packages/ui/component/src/local.ts'],
      ['../../sdk/src/index.ts', 'packages/sdk/src/index.ts'],
      ['packages/ui/component/../../sdk/src/wallet.ts', 'packages/sdk/src/wallet.ts'],
      [join(directory, 'scripts/source.mjs'), 'scripts/source.mjs'],
      [join(tmpdir(), 'external.ts'), join(tmpdir(), 'external.ts')]
    ]
    const lcov = column =>
      entries.map(entry => `SF:${entry[column]}\nDA:2,1\nend_of_record\n`).join('')
    writeFileSync(report, lcov(0))
    execFileSync(process.execPath, [command, report, 'packages/ui/component'], { cwd: directory })
    assert.equal(readFileSync(report, 'utf8'), lcov(1))
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
