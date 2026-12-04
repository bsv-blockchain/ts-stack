// Preload before SDK clients cache fetch, and before Node resolves HTTP destinations.
// The launcher checks the log even if an application catches the request error.
const { appendFileSync } = require('node:fs')
const dns = require('node:dns')
const http = require('node:http')
const https = require('node:https')
const { syncBuiltinESMExports } = require('node:module')

const legacy = [
  'whatsonchain.com',
  'bitails.io',
  'arc.taal.com',
  'arc-test.taal.com',
  'api.taal.com',
  'arc.gorillapool.io',
  'ordinals.gorillapool.io',
  'api.woc-ttn.bsvblockchain.tech'
]

function check(hostname) {
  if (typeof hostname !== 'string') return
  const name = hostname.toLowerCase().replace(/\.$/, '')
  if (legacy.some(domain => name === domain || name.endsWith('.' + domain))) {
    appendFileSync(process.env.TS_STACK_LEGACY_LOG, name + '\n')
    throw new Error('Explorer-denied qualification blocked ' + name)
  }
}

function checkInput(input) {
  if (typeof input === 'string' || input instanceof URL || input instanceof Request) {
    check(new URL(input instanceof Request ? input.url : input).hostname)
  } else if (input != null) {
    check(input.hostname ?? input.host?.split(':')[0])
  }
}

const originalFetch = globalThis.fetch
globalThis.fetch = async function (input, init) {
  checkInput(input)
  return originalFetch(input, init)
}
for (const transport of [http, https]) {
  for (const method of ['get', 'request']) {
    const original = transport[method]
    transport[method] = function (input, options, ...rest) {
      checkInput(input)
      checkInput(options)
      return original.call(this, input, options, ...rest)
    }
  }
}
for (const resolver of [dns, dns.promises]) {
  const original = resolver.lookup
  resolver.lookup = function (name, ...args) {
    check(name)
    return original.call(this, name, ...args)
  }
}
syncBuiltinESMExports()
