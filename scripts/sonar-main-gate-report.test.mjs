import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { parseReportTask, reportMainGate } from './sonar-main-gate-report.mjs'

const REPORT_TASK = [
  'organization=bsv',
  'projectKey=bsv-blockchain_ts-stack',
  'serverUrl=https://sonarcloud.io',
  'dashboardUrl=https://sonarcloud.io/dashboard?id=bsv-blockchain_ts-stack&branch=main',
  'ceTaskId=AZtask1',
  'ceTaskUrl=https://sonarcloud.io/api/ce/task?id=AZtask1'
].join('\n')

const RED_GATE = {
  projectStatus: {
    status: 'ERROR',
    conditions: [
      {
        metricKey: 'new_reliability_rating',
        status: 'OK',
        actualValue: '1',
        comparator: 'GT',
        errorThreshold: '1'
      },
      {
        metricKey: 'new_coverage',
        status: 'ERROR',
        actualValue: '63.9',
        comparator: 'LT',
        errorThreshold: '80'
      }
    ]
  }
}

// Each step is the task state one poll sees: 'QUEUED', 'REPLACED', or a
// processing status of the current task.
function sonarDouble(steps, gate = RED_GATE) {
  const calls = []
  let index = 0
  const fetchImpl = async (url, init) => {
    calls.push({ url, init })
    const { pathname, searchParams } = new URL(url)
    if (pathname === '/api/ce/component') {
      assert.equal(searchParams.get('component'), 'bsv-blockchain_ts-stack')
      const step = steps[Math.min(index++, steps.length - 1)]
      if (step === 'QUEUED')
        return Response.json({
          queue: [{ id: 'AZtask1' }],
          current: { id: 'AZold', status: 'SUCCESS' }
        })
      if (step === 'REPLACED')
        return Response.json({
          queue: [],
          current: { id: 'AZnewer', status: 'SUCCESS', analysisId: 'AN2' }
        })
      return Response.json({
        queue: [],
        current: { id: 'AZtask1', status: step, analysisId: step === 'SUCCESS' ? 'AN1' : undefined }
      })
    }
    if (pathname === '/api/qualitygates/project_status') {
      const byAnalysis = searchParams.get('analysisId') === 'AN1'
      const byBranch =
        searchParams.get('projectKey') === 'bsv-blockchain_ts-stack' &&
        searchParams.get('branch') === 'main'
      assert.ok(byAnalysis || byBranch)
      return Response.json(gate)
    }
    return new Response('{}', { status: 404 })
  }
  return { calls, fetchImpl }
}

function run(fetchImpl, extra = {}) {
  const logs = []
  const summaries = []
  let clock = 0
  const promise = reportMainGate({
    fetchImpl,
    readFile: () => REPORT_TASK,
    appendSummary: text => summaries.push(text),
    log: line => logs.push(line),
    now: () => clock,
    sleep: async ms => {
      clock += ms
    },
    ...extra
  })
  return { promise, logs, summaries }
}

test('a red main gate is reported as a warning and does not fail', async () => {
  const { fetchImpl, calls } = sonarDouble(['QUEUED', 'IN_PROGRESS', 'SUCCESS'])
  const { promise, logs, summaries } = run(fetchImpl)
  assert.equal(await promise, 'ERROR')
  assert.equal(calls.filter(call => call.url.includes('/api/ce/component')).length, 3)
  assert.ok(calls.every(call => call.init === undefined))
  assert.ok(calls.some(call => call.url.includes('analysisId=AN1')))
  assert.match(logs.at(-1), /^::warning title=Sonar quality gate::.*new_coverage=63\.9$/)
  assert.match(summaries[0], /Main-branch Sonar quality gate: ERROR/)
  assert.match(summaries[0], /\| new_coverage \| ERROR \| 63\.9 \| LT 80 \|/)
})

test('a green main gate logs a pass and no warning', async () => {
  const { fetchImpl } = sonarDouble(['SUCCESS'], {
    projectStatus: { status: 'OK', conditions: [] }
  })
  const { promise, logs } = run(fetchImpl)
  assert.equal(await promise, 'OK')
  assert.ok(!logs.some(line => line.startsWith('::warning')))
})

test('a replaced analysis reports the latest main gate', async () => {
  const { fetchImpl, calls } = sonarDouble(['REPLACED'])
  const { promise, logs } = run(fetchImpl)
  assert.equal(await promise, 'ERROR')
  assert.ok(calls.some(call => call.url.includes('branch=main')))
  assert.match(logs[0], /A later main-branch analysis replaced this one/)
})

test('an analysis that does not land fails the step', async () => {
  await assert.rejects(
    run(sonarDouble(['FAILED']).fetchImpl).promise,
    /failed the main-branch analysis/
  )
  await assert.rejects(
    run(sonarDouble(['CANCELED']).fetchImpl).promise,
    /canceled the main-branch analysis/
  )
  await assert.rejects(
    run(sonarDouble(['QUEUED']).fetchImpl, { timeoutMs: 20_000 }).promise,
    /did not process the main-branch analysis in time/
  )
  const broken = async () => new Response('{}', { status: 500 })
  await assert.rejects(run(broken).promise, /returned 500 for \/api\/ce\/component/)
})

test('the report task must name a valid task on SonarQube Cloud', () => {
  assert.deepEqual(parseReportTask(REPORT_TASK), {
    projectKey: 'bsv-blockchain_ts-stack',
    taskId: 'AZtask1',
    dashboardUrl: 'https://sonarcloud.io/dashboard?id=bsv-blockchain_ts-stack&branch=main'
  })
  assert.throws(() => parseReportTask('serverUrl=https://sonarcloud.io'), /no valid ceTaskId/)
  assert.throws(() => parseReportTask('ceTaskId=AZ1'), /no valid projectKey/)
  assert.throws(() => parseReportTask('ceTaskId=../x'), /no valid ceTaskId/)
  assert.throws(
    () => parseReportTask('projectKey=p\nceTaskId=AZ1\nserverUrl=https://example.com'),
    /server other than SonarQube Cloud/
  )
})

test('the main-branch scan uploads without the gate wait and then reports the gate', () => {
  const workflow = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8')
  const scan = workflow.indexOf('- name: SonarQube Cloud scan of the branch with coverage')
  const report = workflow.indexOf('- name: Report the main-branch Sonar quality gate')
  assert.ok(scan > 0 && report > scan)
  const scanStep = workflow.slice(scan, report)
  assert.match(scanStep, /args: -Dsonar\.qualitygate\.wait=false/)
  assert.ok(!scanStep.includes('continue-on-error'))
  const reportStep = workflow.slice(report, report + 600)
  assert.match(reportStep, /github\.event_name == 'push' && github\.ref == 'refs\/heads\/main'/)
  assert.match(reportStep, /run: node scripts\/sonar-main-gate-report\.mjs/)
  assert.ok(!reportStep.includes('continue-on-error'))
  assert.ok(!reportStep.includes('SONAR_TOKEN'))
})
