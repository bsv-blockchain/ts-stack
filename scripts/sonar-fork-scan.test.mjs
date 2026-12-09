import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { forkScanTarget } from './sonar-fork-scan.mjs'

const SHA = 'a'.repeat(40)
const WORKFLOW = readFileSync(
  new URL('../.github/workflows/sonar-fork-scan.yml', import.meta.url),
  'utf8'
)

function forkPullRequest(overrides = {}) {
  return {
    number: 1760,
    state: 'open',
    base: { ref: 'main', repo: { full_name: 'bsv-blockchain/ts-stack' } },
    head: {
      sha: SHA,
      ref: 'fix/wallet-relay',
      repo: { full_name: 'contributor/ts-stack', owner: { login: 'contributor' } }
    },
    ...overrides
  }
}

function apiReturning(pr) {
  const calls = []
  const api = async path => {
    calls.push(path)
    return pr
  }
  return { api, calls }
}

test('fork scan reports the exact fork head on its own pull request key', async () => {
  const { api, calls } = apiReturning(forkPullRequest())
  assert.deepEqual(await forkScanTarget(1760, SHA, { api }), {
    number: 1760,
    sha: SHA,
    scannerArguments: [
      '-Dsonar.pullrequest.key=1760',
      '-Dsonar.pullrequest.branch=contributor:fix/wallet-relay',
      '-Dsonar.pullrequest.base=main',
      `-Dsonar.scm.revision=${SHA}`
    ]
  })
  assert.deepEqual(calls, ['/pulls/1760'])
})

test('fork scan refuses every pull request that is not an open fork pull request to main', async () => {
  for (const [pr, expected] of [
    [forkPullRequest({ number: 1 }), /different pull request/],
    [forkPullRequest({ state: 'closed' }), /is not open/],
    [
      forkPullRequest({ base: { ref: 'release', repo: { full_name: 'bsv-blockchain/ts-stack' } } }),
      /does not target/
    ],
    [
      forkPullRequest({ base: { ref: 'main', repo: { full_name: 'other/repo' } } }),
      /does not target/
    ],
    [forkPullRequest({ head: { sha: SHA, ref: 'x', repo: null } }), /the fork is gone/],
    [
      forkPullRequest({
        head: {
          sha: SHA,
          ref: 'x',
          repo: { full_name: 'bsv-blockchain/ts-stack', owner: { login: 'bsv-blockchain' } }
        }
      }),
      /not from a fork/
    ],
    [
      forkPullRequest({
        head: { ...forkPullRequest().head, sha: 'A'.repeat(40) }
      }),
      /full lowercase commit SHA/
    ]
  ]) {
    await assert.rejects(forkScanTarget(1760, SHA, apiReturning(pr)), expected)
  }
  for (const value of [0, -1, 1.5, Number.NaN])
    await assert.rejects(
      forkScanTarget(value, SHA, apiReturning(forkPullRequest())),
      /positive GitHub ID/
    )
})

test('fork scan refuses a head that is not the reviewed SHA', async () => {
  // A fork can force-push after the review. The scan must not read the new bytes.
  const pushed = forkPullRequest({ head: { ...forkPullRequest().head, sha: 'b'.repeat(40) } })
  const { api, calls } = apiReturning(pushed)
  await assert.rejects(forkScanTarget(1760, SHA, { api }), /not the reviewed a{40}/)
  assert.deepEqual(calls, ['/pulls/1760'])
  for (const reviewed of [undefined, '', 'abc', 'A'.repeat(40), `${SHA}\n`])
    await assert.rejects(
      forkScanTarget(1760, reviewed, apiReturning(forkPullRequest())),
      /full lowercase commit SHA/
    )
})

test('fork scan workflow requires the reviewed head SHA and passes it through env', () => {
  assert.match(WORKFLOW, /\n {6}head-sha:\n(?: {8}.*\n)*? {8}required: true\n/)
  assert.match(WORKFLOW, /HEAD_SHA: \$\{\{ inputs\.head-sha \}\}/)
  assert.doesNotMatch(WORKFLOW, /run:.*inputs\./)
})

test('fork scan rejects a head label that could add a line or an argument', async () => {
  for (const ref of ['a b', 'a\nb', 'a;b', 'a$b', ' a']) {
    const pr = forkPullRequest({ head: { ...forkPullRequest().head, ref } })
    await assert.rejects(
      forkScanTarget(1760, SHA, apiReturning(pr)),
      /Unexpected character|unexpected head label/
    )
  }
})

test('fork scan workflow runs only on maintainer dispatch from main', () => {
  assert.match(WORKFLOW, /^on:\n {2}workflow_dispatch:\n/m)
  assert.doesNotMatch(WORKFLOW, /pull_request_target|workflow_run|issue_comment|\bpull_request:/)
  assert.match(WORKFLOW, /^permissions: \{\}$/m)
  assert.match(WORKFLOW, /if: github\.ref == 'refs\/heads\/main'/)
  assert.doesNotMatch(WORKFLOW, /:\s*write/)
})

test('fork scan workflow treats the fork tree as data and keeps main scanner settings', () => {
  // The resolver and the scanner configuration come from the verified main checkout.
  assert.match(WORKFLOW, /run: node controller\/scripts\/sonar-fork-scan\.mjs/)
  assert.match(
    WORKFLOW,
    /test "\$\(git -C controller rev-parse HEAD\)" = "\$EXPECTED_CONTROLLER_SHA"/
  )
  assert.match(WORKFLOW, /test "\$\(git -C pull-request rev-parse HEAD\)" = "\$EXPECTED_HEAD_SHA"/)
  assert.match(WORKFLOW, /-type l -exec rm -f \{\} \+/)
  assert.match(WORKFLOW, /-name node_modules -prune -exec rm -rf \{\} \+/)
  assert.match(WORKFLOW, /-name sonar-project\.properties -type f -exec rm -f \{\} \+/)
  assert.match(
    WORKFLOW,
    /cp controller\/sonar-project\.properties pull-request\/sonar-project\.properties/
  )
  assert.match(WORKFLOW, /-Dsonar\.host\.url=https:\/\/sonarcloud\.io/)
  assert.equal(WORKFLOW.match(/persist-credentials: false/g)?.length, 2)

  // No step runs a command from the fork tree, and only the scanner step holds the secret.
  const steps = WORKFLOW.split('\n      - name: ').slice(1)
  const secretSteps = steps.filter(step => step.includes('secrets.'))
  assert.equal(secretSteps.length, 1)
  assert.match(secretSteps[0], /^Scan the fork pull request head\n/)
  assert.match(secretSteps[0], /uses: SonarSource\/sonarqube-scan-action@[0-9a-f]{40} /)
  for (const step of steps) {
    const run = step.match(/\n {8}run: [|>]?-?\n?([\s\S]*)$/)?.[1] ?? ''
    assert.doesNotMatch(run, /(?:^|\s)(?:\.\/|bash |sh |node |pnpm|npm|npx)\S*pull-request/, step)
  }
})

test('the repository tracks no symlinks, so the fork scan may remove every symlink', () => {
  const links = execFileSync('git', ['ls-files', '-s'], { encoding: 'utf8' })
    .split('\n')
    .filter(line => line.startsWith('120000 '))
  assert.deepEqual(links, [])
})
