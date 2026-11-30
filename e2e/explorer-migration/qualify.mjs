import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const preload = fileURLToPath(new URL('deny-legacy.cjs', import.meta.url))
const dir = mkdtempSync(join(tmpdir(), 'explorer-denied-'))
const log = join(dir, 'attempts')
const env = {
  ...process.env,
  TS_STACK_LEGACY_LOG: log,
  NODE_OPTIONS: [process.env.NODE_OPTIONS, '--require ' + JSON.stringify(preload)]
    .filter(Boolean)
    .join(' ')
}

const suites = [
  [
    '@bsv/sdk',
    [
      'src/transaction/broadcasters/__tests/DefaultBroadcaster.test.ts',
      'src/transaction/chaintrackers/__tests/DefaultChainTracker.test.ts',
      'src/transaction/fee-models/__tests/LivePolicy.test.ts'
    ]
  ],
  [
    '@bsv/wallet-toolbox',
    [
      'src/monitor/tasks/__tests/TaskReviewProvenTxs.storage.test.ts',
      'src/services/__tests/Services.arcade.test.ts',
      'src/services/__tests/Services.chaintracksNetworks.test.ts',
      'test/Wallet/action/knownTxidsResultBeef.test.ts',
      'test/monitor/reorgRecentProofs.test.ts',
      'src/storage/methods/repairBeefProofs.test.ts',
      'src/storage/methods/reconcileConfirmedSpends.test.ts',
      'src/services/__tests/outpointStatus.test.ts'
    ]
  ],
  ['@bsv/message-box-client', ['src/__tests/PeerPayClientUnit.test.ts']],
  ['@bsv/paymail', ['src/__tests__/paymailExamples.security.test.ts']],
  [
    '@bsv/overlay-topics',
    ['src/btms/__tests/BTMSTopicManager.test.ts', 'src/btms/__tests/BTMSLookupService.test.ts']
  ],
  ['@bsv/overlay-express', ['src/__tests__/OverlayExpress.test.ts']]
]

try {
  const control = spawnSync(
    process.execPath,
    ['-e', "fetch('https://api.whatsonchain.com').catch(() => {})"],
    { env }
  )
  if (control.status !== 0 || readFileSync(log, 'utf8') !== 'api.whatsonchain.com\n') {
    throw new Error('The outbound request control failed')
  }
  writeFileSync(log, '')
  for (const [project, paths] of suites) {
    const flags = project === '@bsv/overlay-topics' ? [] : ['--runInBand']
    const result = spawnSync(
      'pnpm',
      ['--filter', project, 'test', ...flags, '--runTestsByPath', ...paths],
      {
        cwd: root,
        env,
        stdio: 'inherit'
      }
    )
    if (result.error) throw result.error
    const attempts = readFileSync(log, 'utf8').trim()
    if (attempts)
      throw new Error(project + ' attempted legacy access to ' + attempts.split('\n').join(', '))
    if (result.status !== 0) throw new Error(project + ' qualification failed')
  }
  console.log('All selected reference scenarios passed with zero attempted legacy requests.')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
