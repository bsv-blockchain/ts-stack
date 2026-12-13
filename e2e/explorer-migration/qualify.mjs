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
    'packages/sdk',
    [
      'src/transaction/broadcasters/__tests/DefaultBroadcaster.test.ts',
      'src/transaction/chaintrackers/__tests/DefaultChainTracker.test.ts',
      'src/transaction/fee-models/__tests/LivePolicy.test.ts'
    ]
  ],
  [
    'packages/wallet/wallet-toolbox',
    [
      'operator/commands/operatorBehavior.test.ts',
      'operator/commands/operatorExecution.test.ts',
      'src/monitor/tasks/__tests__/TaskReviewConfirmedSpends.test.ts',
      'src/monitor/tasks/__tests/TaskArcSSE.test.ts',
      'src/services/chaintracker/chaintracks/Ingest/__tests/LiveIngestorChaintracksSSE.test.ts',
      'src/monitor/tasks/__tests/TaskReviewProvenTxs.storage.test.ts',
      'src/services/__tests/Services.arcade.test.ts',
      'src/services/__tests/Services.chaintracksNetworks.test.ts',
      'test/Wallet/action/knownTxidsResultBeef.test.ts',
      'test/monitor/reorgRecentProofs.test.ts',
      'src/storage/methods/repairBeefProofs.test.ts',
      'src/storage/methods/reconcileConfirmedSpends.test.ts',
      'src/services/__tests/outpointStatus.test.ts',
      'src/services/__tests/paidOutpoints.test.ts'
    ]
  ],
  ['packages/messaging/message-box-client', ['src/__tests/PeerPayClientUnit.test.ts']],
  ['packages/messaging/ts-paymail', ['src/__tests__/paymailExamples.security.test.ts']],
  [
    'packages/overlays/topics',
    ['src/btms/__tests/BTMSTopicManager.test.ts', 'src/btms/__tests/BTMSLookupService.test.ts']
  ],
  [
    'packages/overlays/overlay',
    [
      'src/__tests/Engine.test.ts',
      'src/__tests/BASMTipReconciliation.test.ts',
      'src/__tests/BASMReconciliation.test.ts',
      'src/__tests/KnexStorage.security.test.ts'
    ]
  ],
  ['packages/overlays/overlay-express', ['src/__tests__/OverlayExpress.test.ts']]
]

function run(label, cwd, args) {
  const result = spawnSync(process.execPath, args, { cwd, env, stdio: 'inherit' })
  if (result.error) throw result.error
  const attempts = readFileSync(log, 'utf8').trim()
  if (attempts)
    throw new Error(label + ' attempted legacy access to ' + attempts.replaceAll('\n', ', '))
  if (result.status !== 0) throw new Error(label + ' qualification failed')
}

try {
  const controls = [
    "await fetch('https://api.whatsonchain.com').catch(() => {})",
    "try { (await import('node:https')).get('https://test-api.bitails.io') } catch {}",
    "try { (await import('node:http')).request({hostname:'arc.taal.com'}) } catch {}",
    "try { (await import('node:dns')).lookup('testnet.arc.gorillapool.io', () => {}) } catch {}",
    "try { await (await import('node:dns/promises')).lookup('api.woc-ttn.bsvblockchain.tech') } catch {}"
  ]
  const control = spawnSync(process.execPath, ['--input-type=module', '-e', controls.join('\n')], {
    env
  })
  const expected = [
    'api.whatsonchain.com',
    'test-api.bitails.io',
    'arc.taal.com',
    'testnet.arc.gorillapool.io',
    'api.woc-ttn.bsvblockchain.tech'
  ]
  if (control.status !== 0 || readFileSync(log, 'utf8').trim() !== expected.join('\n')) {
    throw new Error('Outbound fetch, HTTP or DNS controls failed')
  }
  writeFileSync(log, '')
  run('provider recovery', root, ['e2e/explorer-migration/provider-recovery.mjs'])
  run('reference service configuration', root, [
    '--test',
    'scripts/container-runtime-contract.test.mjs',
    'scripts/wallet-storage-outpoint-config.test.mjs'
  ])
  for (const [project, paths] of suites) {
    const cwd = join(root, project)
    const usesVmModules = [
      'packages/messaging/message-box-client',
      'packages/overlays/topics',
      'packages/overlays/overlay',
      'packages/overlays/overlay-express'
    ].includes(project)
    run(project, cwd, [
      ...(usesVmModules ? ['--experimental-vm-modules'] : []),
      join(cwd, 'node_modules/jest/bin/jest.js'),
      '--runInBand',
      '--watchman=false',
      '--runTestsByPath',
      ...paths
    ])
  }
  if (process.argv[2]) {
    run('standalone MySQL Wallet Storage', root, [
      'e2e/explorer-migration/mysql-proof-recovery.mjs',
      process.argv[2]
    ])
  } else {
    console.log('Standalone MySQL qualification requires the built service directory argument.')
  }
  console.log('All selected reference scenarios passed with zero attempted legacy requests.')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
