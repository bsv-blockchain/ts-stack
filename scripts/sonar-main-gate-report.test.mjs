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

const RUN = {
  GITHUB_SHA: 'a'.repeat(40),
  GITHUB_RUN_ID: '12345',
  GITHUB_RUN_ATTEMPT: '2'
}
const ANALYSIS = { key: 'AN1', revision: RUN.GITHUB_SHA, buildString: '12345-2' }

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
function sonarDouble(steps, gate = RED_GATE, history = [[ANALYSIS]]) {
  const calls = []
  let index = 0
  let searches = 0
  const fetchImpl = async (url, init) => {
    calls.push({ url, init })
    const { pathname, searchParams } = new URL(url)
    if (pathname === '/api/ce/component') {
      assert.equal(searchParams.get('component'), 'bsv-blockchain_ts-stack')
      const step = steps[Math.min(index++, steps.length - 1)]
      if (typeof step === 'number') return new Response('{}', { status: step })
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
    if (pathname === '/api/project_analyses/search') {
      assert.equal(searchParams.get('project'), 'bsv-blockchain_ts-stack')
      assert.equal(searchParams.get('branch'), 'main')
      const analyses = history[Math.min(searches++, history.length - 1)]
      if (typeof analyses === 'number') return new Response('{}', { status: analyses })
      return Response.json({ analyses })
    }
    if (pathname === '/api/qualitygates/project_status') {
      assert.equal(searchParams.toString(), 'analysisId=AN1')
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
    env: RUN,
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

test('a private or replaced task waits for the exact main revision and run attempt', async () => {
  const unrelated = [
    { ...ANALYSIS, key: 'new', revision: 'b'.repeat(40) },
    { ...ANALYSIS, key: 'old', buildString: '12345-1' },
    { ...ANALYSIS, key: 'other', buildString: '999-2' }
  ]
  for (const step of [401, 403, 'REPLACED']) {
    const { fetchImpl, calls } = sonarDouble([step], RED_GATE, [
      unrelated,
      [...unrelated, ANALYSIS]
    ])
    const { promise, summaries, logs } = run(fetchImpl)
    assert.equal(await promise, 'ERROR')
    assert.ok(calls.every(call => call.init === undefined))
    assert.equal(calls.filter(call => call.url.includes('/api/ce/component')).length, 1)
    assert.equal(calls.filter(call => call.url.includes('/api/project_analyses/search')).length, 2)
    assert.match(summaries[0], /Main-branch Sonar quality gate: ERROR/)
    assert.match(logs.at(-1), /new_coverage=63\.9/)
  }
})

test('a missing, stale or unidentifiable analysis cannot produce a gate report', async () => {
  for (const analyses of [
    [],
    [{ ...ANALYSIS, revision: 'b'.repeat(40) }],
    [{ ...ANALYSIS, buildString: '12345-1' }]
  ]) {
    const { fetchImpl, calls } = sonarDouble([401], RED_GATE, [analyses])
    await assert.rejects(run(fetchImpl, { timeoutMs: 5000 }).promise, /in time/)
    assert.ok(calls.every(call => !call.url.includes('qualitygates')))
  }
  for (const env of [{}, { ...RUN, GITHUB_SHA: 'abc123' }, { ...RUN, GITHUB_RUN_ATTEMPT: '' }]) {
    await assert.rejects(
      run(sonarDouble([401]).fetchImpl, { env }).promise,
      /revision and run attempt/
    )
  }
  const invalid = sonarDouble([401], RED_GATE, [[{ ...ANALYSIS, key: '' }]])
  await assert.rejects(run(invalid.fetchImpl).promise, /analysisId/)
  const denied = sonarDouble([401], RED_GATE, [403])
  await assert.rejects(run(denied.fetchImpl).promise, /403 for .*project_analyses/)
  const missing = sonarDouble([401], { projectStatus: { status: 'NONE' } })
  await assert.rejects(run(missing.fetchImpl).promise, /quality gate status/)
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
  assert.ok(scanStep.includes('-Dsonar.buildString=${{ github.run_id }}-${{ github.run_attempt }}'))
  assert.ok(!scanStep.includes('continue-on-error'))
  const reportStep = workflow.slice(report, report + 600)
  assert.match(reportStep, /github\.event_name == 'push' && github\.ref == 'refs\/heads\/main'/)
  assert.match(reportStep, /run: node scripts\/sonar-main-gate-report\.mjs/)
  assert.ok(!reportStep.includes('continue-on-error'))
  assert.ok(!reportStep.includes('SONAR_TOKEN'))
})
