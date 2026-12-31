import { lstat, opendir, rename, rm, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import createKnex, { type Knex } from 'knex'
import { requirePrivatePath, syncPrivateDirectory } from './Brc38PrivateFilesystemNode'
import {
  assertBrc38RetiringProfilePhysicalIdentity,
  type Brc38ProfilePhysicalIdentity
} from './Brc38ProfilePhysicalIdentityNode'
import { readBrc38ProfileRetirementReceipt, type Brc38ProfileCreationGrant } from './Brc38ProfileInventoryClaimNode'
import { closeBrc38UnpooledConnection } from './Brc38StagingCleanupError'

const payload = ['wallet.sqlite-journal', 'wallet.sqlite', 'profile.sqlite-journal', 'profile.sqlite']
async function exists(filename: string): Promise<boolean> {
  try {
    await lstat(filename)
    return true
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw cause
  }
}
async function contents(directory: string, maximumBytes: number): Promise<string[]> {
  const names: string[] = [],
    entries = await opendir(directory)
  let bytes = 0
  for await (const entry of entries) {
    if (names.length >= 6 || ![...payload, 'owner.sqlite', 'owner.sqlite-journal'].includes(entry.name))
      throw new Error('Retiring profile contains an unowned path')
    const stat = await requirePrivatePath(join(directory, entry.name), false)
    bytes += Number(stat.size)
    if (bytes > maximumBytes) throw new Error('Retiring profile physical quota differs')
    names.push(entry.name)
  }
  return names
}
function ownerDatabase(directory: string): Knex {
  return createKnex({
    client: 'better-sqlite3',
    connection: { filename: join(directory, 'owner.sqlite') },
    useNullAsDefault: true,
    acquireConnectionTimeout: 1000,
    pool: {
      min: 1,
      max: 1,
      afterCreate(
        connection: { exec: (sql: string) => unknown; close: () => unknown },
        done: (error: Error | null, value?: unknown) => void
      ) {
        try {
          connection.exec(
            'PRAGMA busy_timeout=0; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA fullfsync=ON; PRAGMA max_page_count=4;'
          )
          done(null, connection)
        } catch (cause) {
          done(closeBrc38UnpooledConnection(connection, cause, 'Retiring profile owner setup failed'))
        }
      }
    }
  })
}
function assertBoundWallet(names: readonly string[], physical: Brc38ProfilePhysicalIdentity): void {
  if (physical.wallet === undefined && names.some(name => name === 'wallet.sqlite' || name === 'wallet.sqlite-journal'))
    throw new Error('Retiring profile contains an unbound wallet')
}
async function removeEmptyRetiredDirectory(
  directory: string,
  originalExists: boolean,
  names: readonly string[]
): Promise<void> {
  if (names.length !== 0) throw new Error('Retiring profile kernel is absent while owned files remain')
  if (originalExists) throw new Error('Unrenamed profile cleanup kernel is absent')
  await rmdir(directory)
  await syncPrivateDirectory(join(directory, '..'))
}
async function removeRetiredPayload(directory: string, physical: Brc38ProfilePhysicalIdentity): Promise<void> {
  for (const name of payload) {
    const filename = join(directory, name)
    if (await exists(filename)) {
      await assertBrc38RetiringProfilePhysicalIdentity(directory, physical)
      await requirePrivatePath(filename, false)
      await rm(filename)
    }
  }
}
/** Resume only a committed inventory retirement under its actual writer. The
 * original kernel file remains until every payload is removed. No catalog is
 * reopened or recreated after partial cleanup. */
export async function finishBrc38ProfileRetirement(grant: Brc38ProfileCreationGrant): Promise<void> {
  const { physical, maximumPhysicalBytes } = await readBrc38ProfileRetirementReceipt(grant),
    directory = grant.directory + '.retired'
  const originalExists = await exists(grant.directory),
    retiredExists = await exists(directory)
  if (originalExists && retiredExists) throw new Error('Ambiguous profile retirement paths')
  if (!originalExists && !retiredExists) return
  const current = originalExists ? grant.directory : directory
  await assertBrc38RetiringProfilePhysicalIdentity(current, physical)
  const names = await contents(current, maximumPhysicalBytes)
  assertBoundWallet(names, physical)
  if (!names.includes('owner.sqlite')) {
    await removeEmptyRetiredDirectory(directory, originalExists, names)
    return
  }
  const before = await requirePrivatePath(join(current, 'owner.sqlite'), false),
    db = ownerDatabase(current)
  let connection: object | undefined
  try {
    connection = (await db.client.acquireConnection()) as object
    await db.raw('BEGIN IMMEDIATE').connection(connection)
    const after = await requirePrivatePath(join(current, 'owner.sqlite'), false)
    if (before.dev !== after.dev || before.ino !== after.ino) throw new Error('Retiring profile owner was replaced')
    const rows = await db('owner')
      .connection(connection)
      .where({ slot: 1 })
      .select(db.raw('CASE WHEN length(CAST(binding AS BLOB))=64 THEN binding ELSE NULL END AS binding'))
      .limit(2)
    if (rows.length !== 1 || rows[0]?.binding !== grant.bindingSha256)
      throw new Error('Retiring profile kernel binding differs')
    await assertBrc38RetiringProfilePhysicalIdentity(current, physical)
    assertBoundWallet(await contents(current, maximumPhysicalBytes), physical)
    if (originalExists) {
      if (await exists(directory)) throw new Error('Ambiguous profile retirement paths')
      await rename(current, directory)
      await syncPrivateDirectory(join(directory, '..'))
    }
    await assertBrc38RetiringProfilePhysicalIdentity(directory, physical)
    const ownedNames = await contents(directory, maximumPhysicalBytes)
    assertBoundWallet(ownedNames, physical)
    await removeRetiredPayload(directory, physical)
    await syncPrivateDirectory(directory)
    await db.raw('ROLLBACK').connection(connection)
  } finally {
    if (connection !== undefined) await db.client.releaseConnection(connection)
    await db.destroy()
  }
  await assertBrc38RetiringProfilePhysicalIdentity(directory, physical)
  const remaining = await contents(directory, maximumPhysicalBytes)
  if (remaining.some(name => name !== 'owner.sqlite')) throw new Error('Retiring profile cleanup remains incomplete')
  await rm(join(directory, 'owner.sqlite'))
  await rmdir(directory)
  await syncPrivateDirectory(join(directory, '..'))
}
