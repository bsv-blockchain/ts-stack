import { appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import {
  assertActiveQueue,
  findAnalysisPr,
  githubClient,
  positiveId,
  queueContext
} from './sonar-queue-context.mjs'

const WAIT_MS = 5 * 60 * 1000
const POLL_MS = 10 * 1000
const SAFE_ARGUMENT = /^-Dsonar\.[a-z.]+=[A-Za-z0-9._/-]+$/

async function waitForDraft(read, deadline, { now, sleep, log }) {
  const pr = await read()
  if (pr) return pr
  if (now() >= deadline) throw new Error('Timed out waiting for the controller analysis draft')
  log('Waiting for the controller draft of the exact queue commit')
  await sleep(POLL_MS)
  return await waitForDraft(read, deadline, { now, sleep, log })
}

/** Scanner arguments that report the exact queue commit on the controller draft.
 * Every value comes from the canonical GitHub run and the verified draft. No
 * event-file field and no value that a contributor controls reaches the scanner.
 */
export async function queueScanArguments(runId, dependencies = {}) {
  const fetchImpl = dependencies.fetchImpl ?? globalThis.fetch
  const api = dependencies.api ?? githubClient(process.env.GITHUB_TOKEN, fetchImpl)
  const now = dependencies.now ?? Date.now
  const sleep = dependencies.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)))
  const log = dependencies.log ?? console.log
  const context = queueContext(
    await api(`/actions/runs/${positiveId(runId)}`),
    dependencies.baseBranch ?? 'main'
  )
  await assertActiveQueue(api, context)
  const pr = await waitForDraft(() => findAnalysisPr(api, context), now() + WAIT_MS, {
    now,
    sleep,
    log
  })
  await assertActiveQueue(api, context)
  const scannerArguments = [
    `-Dsonar.pullrequest.key=${positiveId(pr.number)}`,
    `-Dsonar.pullrequest.branch=${context.branch}`,
    `-Dsonar.pullrequest.base=${context.baseBranch}`,
    `-Dsonar.scm.revision=${context.sha}`
  ]
  // The values come from the GitHub API and go to a workflow output file. Accept
  // the characters of a Git ref name only, so no value can add a line or an argument.
  for (const argument of scannerArguments)
    if (!SAFE_ARGUMENT.test(argument)) throw new Error('Unexpected character in a scanner argument')
  return scannerArguments
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.env.GITHUB_EVENT_NAME !== 'merge_group') throw new Error('Expected merge_group')
    const scannerArguments = await queueScanArguments(Number(process.env.GITHUB_RUN_ID))
    appendFileSync(process.env.GITHUB_OUTPUT, `arguments=${scannerArguments.join(' ')}\n`)
    console.log(`Queue scan reports as: ${scannerArguments.join(' ')}`)
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  }
}
