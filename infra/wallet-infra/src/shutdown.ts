import type {
  AdminServer,
  Monitor,
  StorageServer,
  Wallet
} from '@bsv/wallet-toolbox'
import type { ChildProcess } from 'node:child_process'

interface Runtime {
  monitor: Pick<Monitor, 'stopTasks' | 'destroy'>
  server: Pick<StorageServer, 'close'>
  wallet: Pick<Wallet, 'destroy'>
}

interface MonitorAdmin {
  server: Pick<AdminServer, 'close'>
  authWallet: Pick<Wallet, 'destroy'>
}

/** Drain listeners and running work before releasing subscriptions and storage. */
export async function shutdownWallet(
  runtime: Runtime,
  tasks?: Promise<void>,
  admin?: MonitorAdmin,
  nginx?: Pick<ChildProcess, 'kill'>
): Promise<void> {
  const failures: unknown[] = []
  const cleanup = async (
    step: () => void | boolean | Promise<void>
  ): Promise<void> => {
    try {
      await step()
    } catch (error) {
      failures.push(error)
    }
  }

  if (tasks) await cleanup(() => runtime.monitor.stopTasks())
  await Promise.all([
    cleanup(() => tasks),
    cleanup(() => nginx?.kill('SIGTERM')),
    cleanup(() => admin?.server.close()),
    // StorageServer also drains in-flight snapshot captures and commits.
    cleanup(() => runtime.server.close())
  ])
  await cleanup(() => runtime.monitor.destroy())
  await cleanup(() => admin?.authWallet.destroy())
  await cleanup(() => runtime.wallet.destroy())
  if (failures.length)
    throw new AggregateError(failures, 'Wallet shutdown failed')
}
