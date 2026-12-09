import { appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { REPOSITORY, githubClient, positiveId, revision } from './sonar-queue-context.mjs'

const BASE_BRANCH = 'main'
// A Git ref name and the owner:branch label SonarCloud shows for a fork. The
// values go to a workflow output file, so no value can add a line or an argument.
const SAFE_ARGUMENT = /^-Dsonar\.[a-z.]+=[A-Za-z0-9._/:-]+$/

/** Resolve one open fork pull request to the scanner arguments for its exact head.
 * The maintainer names the head SHA that they reviewed. The GitHub API must
 * still report that head, so a fork that pushes after the review gets no scan.
 * The caller checks out refs/pull/<number>/head and must confirm this SHA again.
 */
export async function forkScanTarget(pullRequestNumber, reviewedHeadSha, dependencies = {}) {
  const api =
    dependencies.api ??
    githubClient(process.env.GITHUB_TOKEN, dependencies.fetchImpl ?? globalThis.fetch)
  const number = positiveId(pullRequestNumber)
  const reviewedSha = revision(reviewedHeadSha)
  const pr = await api(`/pulls/${number}`)
  if (pr?.number !== number) throw new Error('GitHub returned a different pull request')
  if (pr.state !== 'open') throw new Error(`Pull request #${number} is not open`)
  if (pr.base?.repo?.full_name !== REPOSITORY || pr.base?.ref !== BASE_BRANCH)
    throw new Error(`Pull request #${number} does not target ${REPOSITORY} ${BASE_BRANCH}`)
  const headRepository = pr.head?.repo?.full_name
  if (typeof headRepository !== 'string')
    throw new Error(`Pull request #${number} has no head repository; the fork is gone`)
  // ci.yml already scans same-repository pull requests with the repository secret.
  if (headRepository === REPOSITORY)
    throw new Error(`Pull request #${number} is not from a fork; ci.yml scans it`)
  const sha = revision(pr.head?.sha)
  if (sha !== reviewedSha)
    throw new Error(
      `Pull request #${number} head is ${sha}, not the reviewed ${reviewedSha}; review the new head and dispatch again`
    )
  const owner = pr.head?.repo?.owner?.login
  const ref = pr.head?.ref
  if (typeof owner !== 'string' || typeof ref !== 'string' || ref !== ref.trim())
    throw new Error(`Pull request #${number} has an unexpected head label`)

  const scannerArguments = [
    `-Dsonar.pullrequest.key=${number}`,
    `-Dsonar.pullrequest.branch=${owner}:${ref}`,
    `-Dsonar.pullrequest.base=${BASE_BRANCH}`,
    `-Dsonar.scm.revision=${sha}`
  ]
  for (const argument of scannerArguments)
    if (!SAFE_ARGUMENT.test(argument)) throw new Error('Unexpected character in a scanner argument')
  return { number, sha, scannerArguments }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch')
      throw new Error('Expected workflow_dispatch')
    const target = await forkScanTarget(Number(process.env.PULL_REQUEST), process.env.HEAD_SHA)
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `number=${target.number}\nsha=${target.sha}\narguments=${target.scannerArguments.join(' ')}\n`
    )
    console.log(`Fork scan reports as: ${target.scannerArguments.join(' ')}`)
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  }
}
