#!/usr/bin/env node

// Report the SonarQube Cloud quality gate of the main-branch analysis.
//
// The main-branch scan uploads without sonar.qualitygate.wait, so a red gate
// does not fail main CI. Pull requests and queue commits keep their own gate.
// This script waits until SonarQube Cloud processes the uploaded report, then
// writes the gate result as a job summary and as an Actions warning.
// It fails only when the analysis does not land: a missing report task, a
// failed or cancelled processing task, or no result before the deadline.

import { appendFileSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const SONAR_ORIGIN = 'https://sonarcloud.io'
const DEFAULT_TIMEOUT_MS = 600_000
const POLL_MS = 5_000

export function parseReportTask(text) {
  const values = {}
  for (const line of text.split('\n')) {
    const index = line.indexOf('=')
    if (index > 0) values[line.slice(0, index).trim()] = line.slice(index + 1).trim()
  }
  if (!values.ceTaskId || !/^[A-Za-z0-9_-]+$/.test(values.ceTaskId))
    throw new Error('The Sonar report task has no valid ceTaskId.')
  if (values.serverUrl && new URL(values.serverUrl).origin !== SONAR_ORIGIN)
    throw new Error('The Sonar report task names a server other than SonarQube Cloud.')
  if (!values.projectKey || !/^[A-Za-z0-9_.:-]+$/.test(values.projectKey))
    throw new Error('The Sonar report task has no valid projectKey.')
  return {
    projectKey: values.projectKey,
    taskId: values.ceTaskId,
    dashboardUrl: values.dashboardUrl ?? ''
  }
}

async function readJson(fetchImpl, path) {
  return responseJson(await fetchImpl(`${SONAR_ORIGIN}${path}`), path)
}

function responseJson(response, path) {
  if (!response.ok)
    throw new Error(`SonarQube Cloud returned ${response.status} for ${path.split('?')[0]}.`)
  return response.json()
}

// Reads one compute-engine state of the project. Returns { pending: true }
// while the task waits or runs, and { analysisId } when it is done. The
// analysisId is undefined when a later task on the project replaced this
// task as the current task before this step could read it.
export function taskOutcome({ queue, current }, taskId) {
  if ((queue ?? []).some(task => task.id === taskId)) return { pending: true }
  if (current?.id !== taskId) return { analysisId: undefined }
  if (current.status === 'FAILED' || current.status === 'CANCELED')
    throw new Error(`SonarQube Cloud ${current.status.toLowerCase()} the main-branch analysis.`)
  if (current.status !== 'SUCCESS') return { pending: true }
  if (!current.analysisId) throw new Error('The processed Sonar task has no analysisId.')
  return { analysisId: current.analysisId }
}

// A public project may still require authentication for compute-engine
// queries. A main push records the run attempt so an older analysis of the
// same commit cannot stand in for this upload.
async function mainAnalysis(fetchImpl, projectKey, env) {
  const { GITHUB_SHA: revision, GITHUB_RUN_ID: run, GITHUB_RUN_ATTEMPT: attempt } = env
  if (!/^[a-f0-9]{40}$/.test(revision) || !/^[1-9]\d*$/.test(run) || !/^[1-9]\d*$/.test(attempt))
    throw new Error('Expected a full main revision and run attempt for Sonar analysis lookup.')
  const build = `${run}-${attempt}`
  const { analyses } = await readJson(
    fetchImpl,
    `/api/project_analyses/search?project=${encodeURIComponent(projectKey)}&branch=main`
  )
  const match = analyses.find(item => item.revision === revision && item.buildString === build)
  if (!match) return undefined
  if (!match.key) throw new Error('The processed Sonar analysis has no analysisId.')
  return match.key
}

async function readTask(fetchImpl, projectKey, taskId) {
  const path = `/api/ce/component?component=${encodeURIComponent(projectKey)}`
  const response = await fetchImpl(`${SONAR_ORIGIN}${path}`)
  if (response.status === 401 || response.status === 403) return { pending: false }
  const state = await responseJson(response, path)
  return taskOutcome(state, taskId)
}

export async function waitForAnalysis(
  projectKey,
  taskId,
  { fetchImpl, now, sleep, timeoutMs, env = process.env }
) {
  const deadline = now() + timeoutMs
  let useHistory = false
  for (;;) {
    if (!useHistory) {
      const task = await readTask(fetchImpl, projectKey, taskId)
      if (task.analysisId) return task.analysisId
      useHistory = !task.pending
    }
    if (useHistory) {
      const analysisId = await mainAnalysis(fetchImpl, projectKey, env)
      if (analysisId) return analysisId
    }
    if (now() >= deadline)
      throw new Error('SonarQube Cloud did not process the main-branch analysis in time.')
    await sleep(POLL_MS)
  }
}

export function formatGate(projectStatus, dashboardUrl) {
  const lines = [`## Main-branch Sonar quality gate: ${projectStatus.status}`, '']
  if (dashboardUrl) lines.push(`Dashboard: ${dashboardUrl}`, '')
  lines.push('| Condition | Status | Actual | Threshold |', '| --- | --- | --- | --- |')
  for (const condition of projectStatus.conditions ?? []) {
    lines.push(
      `| ${condition.metricKey} | ${condition.status} | ${condition.actualValue ?? ''} | ${condition.comparator} ${condition.errorThreshold ?? ''} |`
    )
  }
  return `${lines.join('\n')}\n`
}

export async function reportMainGate(options = {}) {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const log = options.log ?? console.log
  const readFile = options.readFile ?? (path => readFileSync(path, 'utf8'))
  const appendSummary =
    options.appendSummary ??
    (text => {
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text)
    })
  const { projectKey, taskId, dashboardUrl } = parseReportTask(
    readFile(options.reportTask ?? '.scannerwork/report-task.txt')
  )
  const analysisId = await waitForAnalysis(projectKey, taskId, {
    fetchImpl,
    env: options.env,
    now: options.now ?? Date.now,
    sleep: options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms))),
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  })
  const { projectStatus } = await readJson(
    fetchImpl,
    `/api/qualitygates/project_status?analysisId=${encodeURIComponent(analysisId)}`
  )
  if (!['OK', 'WARN', 'ERROR'].includes(projectStatus?.status))
    throw new Error('SonarQube Cloud returned no valid quality gate status.')
  appendSummary(formatGate(projectStatus, dashboardUrl))
  if (projectStatus.status === 'OK') {
    log('The main-branch Sonar quality gate passed.')
  } else {
    const failed = (projectStatus.conditions ?? [])
      .filter(condition => condition.status === 'ERROR')
      .map(condition => `${condition.metricKey}=${condition.actualValue}`)
    log(
      `::warning title=Sonar quality gate::The main-branch gate is ${projectStatus.status}: ${failed.join(', ')}`
    )
  }
  return projectStatus.status
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    await reportMainGate()
  } catch (error) {
    console.error(`::error title=Sonar analysis::${error.message}`)
    process.exitCode = 1
  }
}
