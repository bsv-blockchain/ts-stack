import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Monitor } from '@bsv/wallet-toolbox'
import { shutdownWallet } from '../out/src/shutdown.js'

test('a running monitor drains before the event stream and wallet close', async () => {
  const order = []
  const services = {
    chain: 'test',
    options: {
      chaintracks: { chain: 'test' },
      arcadeUrl: 'https://example.org'
    }
  }
  const storage = {
    runAsStorageProvider: async fn => fn({ insertMonitorEvent: async () => {} })
  }
  const monitor = new Monitor({
    ...Monitor.createDefaultWalletMonitorOptions(
      'test',
      storage,
      services,
      undefined,
      'multiuser'
    ),
    loadLastSSEEventId: async () => undefined,
    callbackToken: 'test-feed',
    EventSourceClass: class {
      constructor() {
        order.push('open')
      }
      addEventListener() {}
      close() {
        order.push('stream closed')
      }
    }
  })
  await monitor._tasks.find(task => task.name === 'ArcadeSSE').asyncSetup()
  const task = Promise.withResolvers()
  const listener = Promise.withResolvers()
  const stopping = shutdownWallet(
    {
      monitor,
      server: { close: () => listener.promise },
      wallet: { destroy: async () => order.push('wallet closed') }
    },
    task.promise
  )
  listener.resolve()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(order, ['open'])
  task.resolve()
  await stopping
  assert.deepEqual(order, ['open', 'stream closed', 'wallet closed'])
})

test('cleanup continues if the task, administrator or monitor fails', async () => {
  const order = []
  const runtime = {
    monitor: {
      stopTasks() {
        order.push('stop')
      },
      async destroy() {
        order.push('monitor')
        throw new Error('unsubscribe')
      }
    },
    server: { close: async () => order.push('storage listener') },
    wallet: { destroy: async () => order.push('wallet') }
  }
  const admin = {
    server: {
      close: async () => {
        throw new Error('admin')
      }
    },
    authWallet: { destroy: async () => order.push('admin wallet') }
  }
  const nginx = { kill: signal => order.push(signal) }
  await assert.rejects(
    shutdownWallet(runtime, Promise.reject(new Error('task')), admin, nginx),
    error => {
      assert.ok(error instanceof AggregateError)
      assert.deepEqual(error.errors.map(e => e.message).sort(), [
        'admin',
        'task',
        'unsubscribe'
      ])
      return true
    }
  )
  assert.deepEqual(order, [
    'stop',
    'SIGTERM',
    'storage listener',
    'monitor',
    'admin wallet',
    'wallet'
  ])
})

test('without a scheduler, the server still drains before storage closes', async () => {
  const order = []
  const drain = Promise.withResolvers()
  const stopping = shutdownWallet({
    monitor: {
      stopTasks: assert.fail,
      destroy: async () => order.push('monitor')
    },
    server: { close: () => drain.promise },
    wallet: { destroy: async () => order.push('wallet') }
  })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(order, [])
  drain.resolve()
  await stopping
  assert.deepEqual(order, ['monitor', 'wallet'])
})
