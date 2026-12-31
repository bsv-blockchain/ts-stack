import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import createKnex, { type Knex } from 'knex'
import * as physicalIdentity from './Brc38ProfilePhysicalIdentityNode'
import { captureBrc38ProfilePhysicalIdentity } from './Brc38ProfilePhysicalIdentityNode'
import { createBrc38ProfileRetirementGrant, type Brc38ProfileCreationGrant } from './Brc38ProfileInventoryClaimNode'
import { finishBrc38ProfileRetirement } from './Brc38ProfileRetirementNode'

const bindingSha256 = 'ab'.repeat(32),
  inventory = { rootId: 'root', profileId: 'profile', policySha256: 'cd'.repeat(32) }
function db(filename: string) {
  return createKnex({
    client: 'better-sqlite3',
    connection: { filename },
    useNullAsDefault: true,
    pool: {
      min: 1,
      max: 1,
      afterCreate(c: { exec: (sql: string) => void }, done: (error: Error | null, c: unknown) => void) {
        c.exec('PRAGMA busy_timeout=0; PRAGMA journal_mode=DELETE')
        done(null, c)
      }
    }
  })
}
describe('durable physical retirement without reopening removed profile catalog', () => {
  let root: string, original: string, retired: string, catalog: Knex
  beforeEach(async () => {
    root = await fs.mkdtemp(join(tmpdir(), 'profile-cleanup-'))
    original = join(root, inventory.profileId)
    retired = original + '.retired'
    await fs.mkdir(original, { mode: 0o700 })
    await fs.writeFile(join(original, 'profile.sqlite'), 'original catalog', { mode: 0o600 })
    await fs.writeFile(join(original, 'wallet.sqlite'), 'original wallet', { mode: 0o600 })
    const ownerFile = join(original, 'owner.sqlite')
    await fs.writeFile(ownerFile, '', { mode: 0o600 })
    const owner = db(ownerFile)
    await owner.schema.createTable('owner', t => {
      t.integer('slot').primary()
      t.string('binding')
    })
    await owner('owner').insert({ slot: 1, binding: bindingSha256 })
    await owner.destroy()
    const physical = await captureBrc38ProfilePhysicalIdentity(original, true),
      fixedJson = JSON.stringify({ inventory, bindingSha256, retirementPhysicalIdentity: physical })
    catalog = db(join(root, 'profile-inventory.sqlite'))
    await catalog.schema.createTable('profile_inventory_capacity', t => {
      t.integer('slot')
      t.string('rootId')
      t.string('policySha256')
    })
    await catalog('profile_inventory_capacity').insert({
      slot: 1,
      rootId: inventory.rootId,
      policySha256: inventory.policySha256
    })
    await catalog.schema.createTable('profile_inventory', t => {
      t.string('id')
      t.string('bindingSha256')
      t.string('state')
      t.text('fixedJson')
      t.string('fixedSha256')
      t.bigInteger('maximumPhysicalBytes')
    })
    await catalog('profile_inventory').insert({
      id: inventory.profileId,
      bindingSha256,
      state: 'retiring',
      fixedJson,
      fixedSha256: createHash('sha256').update(fixedJson).digest('hex'),
      maximumPhysicalBytes: 1048576
    })
  })
  afterEach(async () => {
    jest.restoreAllMocks()
    await catalog.destroy()
    await fs.rm(root, { recursive: true, force: true })
  })
  async function collect(work = (grant: Brc38ProfileCreationGrant) => finishBrc38ProfileRetirement(grant)) {
    return await catalog.transaction(async trx => {
      const grant = await createBrc38ProfileRetirementGrant(trx, root, inventory, bindingSha256)
      await work(grant)
      await trx('profile_inventory').delete()
    })
  }
  test('partial removal deterministically deletes the catalog then fails and a fresh grant completes', async () => {
    const actualRm = fs.rm
    const failed = jest.spyOn(fs, 'rm').mockImplementation(async (filename, options) => {
      if (String(filename) === join(retired, 'profile.sqlite')) {
        await actualRm(filename, options)
        throw Object.assign(new Error('synthetic partial deletion'), { code: 'EACCES' })
      }
      return await actualRm(filename, options)
    })
    await expect(collect()).rejects.toMatchObject({ code: 'EACCES' })
    failed.mockRestore()
    await expect(fs.lstat(join(retired, 'profile.sqlite'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await fs.lstat(join(retired, 'owner.sqlite'))).isFile()).toBe(true)
    expect(await catalog('profile_inventory')).toHaveLength(1)
    await collect()
    await expect(fs.lstat(retired)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await catalog('profile_inventory')).toHaveLength(0)
  })
  test('durable receipt before rename resumes the original path', async () => {
    await collect()
    await expect(fs.lstat(original)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(fs.lstat(retired)).rejects.toMatchObject({ code: 'ENOENT' })
  })
  test('a held kernel refuses before rename and preserves both paths', async () => {
    const owner = db(join(original, 'owner.sqlite')),
      connection = await owner.client.acquireConnection()
    await owner.raw('BEGIN IMMEDIATE').connection(connection)
    try {
      await expect(collect()).rejects.toThrow()
      expect((await fs.lstat(original)).isDirectory()).toBe(true)
      await expect(fs.lstat(retired)).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await catalog('profile_inventory')).toHaveLength(1)
    } finally {
      await owner.raw('ROLLBACK').connection(connection)
      await owner.client.releaseConnection(connection)
      await owner.destroy()
    }
  })
  test('only an empty original retired directory may finish after owner removal', async () => {
    await fs.rename(original, retired)
    for (const name of await fs.readdir(retired)) await fs.rm(join(retired, name))
    await collect()
    await expect(fs.lstat(retired)).rejects.toMatchObject({ code: 'ENOENT' })
  })
  test.each(['foreign', 'replaced wallet', 'symlink', 'missing owner'] as const)(
    'rejects %s and keeps the charge',
    async mutation => {
      await fs.rename(original, retired)
      if (mutation === 'foreign') await fs.writeFile(join(retired, 'foreign'), 'untouched', { mode: 0o600 })
      if (mutation === 'replaced wallet') {
        await fs.rename(join(retired, 'wallet.sqlite'), join(root, 'saved-wallet'))
        await fs.writeFile(join(retired, 'wallet.sqlite'), 'replacement', { mode: 0o600 })
      }
      if (mutation === 'symlink') {
        await fs.rm(join(retired, 'wallet.sqlite'))
        await fs.symlink(join(root, 'outside'), join(retired, 'wallet.sqlite'))
      }
      if (mutation === 'missing owner') await fs.rm(join(retired, 'owner.sqlite'))
      await expect(collect()).rejects.toThrow()
      expect(await catalog('profile_inventory')).toHaveLength(1)
      expect((await fs.lstat(retired)).isDirectory()).toBe(true)
    }
  )
  test('ambiguous original and retired paths refuse without removing either', async () => {
    await fs.mkdir(retired, { mode: 0o700 })
    await expect(collect()).rejects.toThrow('Ambiguous')
    expect((await fs.lstat(original)).isDirectory()).toBe(true)
    expect((await fs.lstat(retired)).isDirectory()).toBe(true)
  })
  test.each(['retirement directory', 'unbound wallet journal'] as const)(
    'rechecks %s under the owner lock before the first rename',
    async change => {
      if (change === 'unbound wallet journal') {
        await fs.rm(join(original, 'wallet.sqlite'))
        const row = await catalog('profile_inventory').first(),
          fixed = JSON.parse(row.fixedJson)
        delete fixed.retirementPhysicalIdentity.wallet
        const fixedJson = JSON.stringify(fixed)
        await catalog('profile_inventory').update({
          fixedJson,
          fixedSha256: createHash('sha256').update(fixedJson).digest('hex')
        })
      }
      const before = await fs.lstat(original),
        actual = physicalIdentity.assertBrc38RetiringProfilePhysicalIdentity
      let calls = 0,
        injected: Awaited<ReturnType<typeof fs.lstat>> | undefined
      jest.spyOn(physicalIdentity, 'assertBrc38RetiringProfilePhysicalIdentity').mockImplementation(async (...args) => {
        await actual(...args)
        calls++
        if (calls === 2) {
          if (change === 'retirement directory') {
            await fs.mkdir(retired, { mode: 0o700 })
            injected = await fs.lstat(retired)
          } else await fs.writeFile(join(original, 'wallet.sqlite-journal'), 'unbound journal', { mode: 0o600 })
        }
      })
      await expect(collect()).rejects.toThrow(change === 'retirement directory' ? 'Ambiguous' : 'unbound wallet')
      expect((await fs.lstat(original)).ino).toBe(before.ino)
      if (injected !== undefined) expect((await fs.lstat(retired)).ino).toBe(injected.ino)
      else expect(await fs.readFile(join(original, 'wallet.sqlite-journal'), 'utf8')).toBe('unbound journal')
      expect(await catalog('profile_inventory')).toHaveLength(1)
    }
  )
  test.each(['wallet.sqlite', 'wallet.sqlite-journal'] as const)(
    'a newly introduced %s without a recorded wallet inode is never deleted',
    async name => {
      const row = await catalog('profile_inventory').first(),
        fixed = JSON.parse(row.fixedJson)
      delete fixed.retirementPhysicalIdentity.wallet
      const fixedJson = JSON.stringify(fixed)
      await catalog('profile_inventory').update({
        fixedJson,
        fixedSha256: createHash('sha256').update(fixedJson).digest('hex')
      })
      await fs.rm(join(original, 'wallet.sqlite'))
      await fs.writeFile(join(original, name), 'unbound payload', { mode: 0o600 })
      const before = await fs.lstat(original)
      await expect(collect()).rejects.toThrow('unbound wallet')
      expect(await fs.readFile(join(original, name), 'utf8')).toBe('unbound payload')
      expect((await fs.lstat(original)).ino).toBe(before.ino)
      await expect(fs.lstat(retired)).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await catalog('profile_inventory')).toHaveLength(1)
    }
  )
  test('legacy missing receipt refuses without creating a catalog or kernel', async () => {
    await fs.rename(original, retired)
    await fs.rm(join(retired, 'profile.sqlite'))
    const fixedJson = JSON.stringify({ inventory, bindingSha256 })
    await catalog('profile_inventory').update({
      fixedJson,
      fixedSha256: createHash('sha256').update(fixedJson).digest('hex')
    })
    await expect(collect()).rejects.toThrow('receipt differs')
    await expect(fs.lstat(join(retired, 'profile.sqlite'))).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
