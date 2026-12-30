import knexFactory from 'knex'
import { down, up } from '../2026-12-30-001-delivery-nonce.js'
import { bindLegacyDeliveries } from '../../utils/messageAck.js'

test('delivery revisions migrate without changing history or crossing recipient and box scope', async () => {
  const db = knexFactory({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true
  })
  try {
    await db.schema.createTable('messages', table => {
      table.string('messageId').primary()
      table.string('recipient').notNullable()
      table.integer('messageBoxId').notNullable()
    })
    const same = { recipient: 'alice', messageBoxId: 1 }
    await db('messages').insert([
      { ...same, messageId: 'a' },
      { ...same, messageId: 'b' },
      { ...same, messageId: 'c', messageBoxId: 2 },
      { ...same, messageId: 'd', recipient: 'bob' }
    ])
    await up(db)
    await up(db)
    const ids = ['a', 'b', 'c', 'd']
    const read = async () => await db('messages').orderBy('messageId').pluck('delivery_nonce')
    expect(await read()).toEqual([null, null, null, null])
    await bindLegacyDeliveries(db, 'alice', 1, ids)
    const revisions = await read()
    expect(revisions).toEqual([
      expect.stringMatching(/^[0-9a-f]{64}$/),
      expect.stringMatching(/^[0-9a-f]{64}$/),
      null,
      null
    ])
    expect(revisions[0]).not.toBe(revisions[1])
    await bindLegacyDeliveries(db, 'alice', 1, ids)
    await expect(down(db)).rejects.toThrow('Cannot discard delivery revisions')
    expect(await read()).toEqual(revisions)
    await db('messages').where(same).del()
    await down(db)
    await down(db)
    expect(await db.schema.hasColumn('messages', 'delivery_nonce')).toBe(false)
    expect(await db('messages').orderBy('messageId').pluck('messageId')).toEqual(['c', 'd'])
  } finally {
    await db.destroy()
  }
})
