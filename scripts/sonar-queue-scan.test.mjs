import assert from 'node:assert/strict'
import test from 'node:test'
import { queueScanArguments } from './sonar-queue-scan.mjs'
import { CONTEXT, SHA, queueFixture } from './sonar-queue-test-fixture.mjs'

test('queue scan reports the exact queue commit on the verified controller draft', async () => {
  const { dependencies } = queueFixture()
  assert.deepEqual(await queueScanArguments(42, dependencies), [
    '-Dsonar.pullrequest.key=71',
    `-Dsonar.pullrequest.branch=${CONTEXT.branch}`,
    '-Dsonar.pullrequest.base=main',
    `-Dsonar.scm.revision=${SHA}`
  ])
})

test('queue scan waits for the controller draft and fails without one', async () => {
  const { state, dependencies } = queueFixture({ prs: [] })
  await assert.rejects(queueScanArguments(42, dependencies), /Timed out waiting/)
  assert.ok(state.calls.some(call => call.path.startsWith('/pulls?')))
})

test('queue scan refuses a stale queue, a foreign draft and a non-queue run', async () => {
  for (const [mutation, expected] of [
    [
      state => {
        state.queueSha = 'b'.repeat(40)
      },
      /Queue ref no longer identifies this commit/
    ],
    [
      state => {
        state.ancestor = false
      },
      /Current base is not an ancestor/
    ],
    [
      state => {
        state.prs[0].user.id = 1
      },
      /identity or ownership mismatch/
    ],
    [
      state => {
        state.prs[0].head.sha = 'b'.repeat(40)
      },
      /identity or ownership mismatch/
    ],
    [
      state => {
        state.run.event = 'pull_request'
      },
      /Not a canonical CI merge-group run/
    ]
  ]) {
    const { state, dependencies } = queueFixture()
    mutation(state)
    await assert.rejects(queueScanArguments(42, dependencies), expected)
  }
})

test('queue scan performs no GitHub write', async () => {
  const { state, dependencies } = queueFixture()
  await queueScanArguments(42, dependencies)
  assert.ok(state.calls.every(call => (call.method ?? 'GET') === 'GET'))
})

test('queue scan refuses a value that could add a line or a scanner argument', async () => {
  for (const baseBranch of ['main\nother=1', 'main -Dsonar.token=x', 'main;x', '']) {
    const { dependencies } = queueFixture()
    await assert.rejects(queueScanArguments(42, { ...dependencies, baseBranch }))
  }
})
