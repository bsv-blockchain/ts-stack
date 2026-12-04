import assert from 'node:assert/strict'
import { access, copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, preview } from 'vite'
import puppeteer from 'puppeteer-core'
import { installPackedConsumer } from '../../../../scripts/check-browser-package.mjs'

const directory = fileURLToPath(new URL('..', import.meta.url))
const manifest = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'))
const work = await mkdtemp(join(tmpdir(), 'epic-browser-runtime-'))
let consumer, server, browser
try {
  consumer = await installPackedConsumer(directory, manifest, work)
  await writeFile(
    join(consumer, 'index.html'),
    '<!doctype html><meta charset="utf-8"><script type="module" src="/main.js"></script>'
  )
  await copyFile(
    new URL('../test/browser-consumer.mjs', import.meta.url),
    join(consumer, 'main.js')
  )
  await build({ root: consumer, configFile: false, logLevel: 'error', build: { sourcemap: true } })
  server = await preview({
    root: consumer,
    configFile: false,
    preview: { host: '127.0.0.1', port: 0 },
    logLevel: 'error'
  })
  const origin = server.resolvedUrls.local[0]
  let chrome
  for (const candidate of [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium'
  ].filter(Boolean)) {
    try {
      await access(candidate)
      chrome = candidate
      break
    } catch {}
  }
  assert(chrome, 'Chrome is required for EPIC native IndexedDB verification')
  for (const write of [true, false]) {
    browser = await puppeteer.launch({
      executablePath: chrome,
      headless: true,
      userDataDir: join(work, 'profile'),
      args: ['--no-sandbox']
    })
    const page = await browser.newPage()
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    await page.goto(origin)
    await page
      .waitForFunction(() => typeof window.exercise === 'function', { timeout: 10_000 })
      .catch(e => {
        throw Error(errors.join('\n') || e.message)
      })
    const state = await page.evaluate(w => window.exercise(w), write)
    assert.deepEqual(state, { revision: 1, memo: 'browser receipt', other: 0 })
    assert.deepEqual(errors, [])
    await browser.close()
    browser = undefined
  }
  console.log(
    'Chromium verified codecs, BRC-100 WalletClient encryption, IndexedDB restart and identity isolation.'
  )
} finally {
  await browser?.close()
  await server?.close()
  if (consumer) await rm(consumer, { force: true, recursive: true })
  await rm(work, { force: true, recursive: true })
}
