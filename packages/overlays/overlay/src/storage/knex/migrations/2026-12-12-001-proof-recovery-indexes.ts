import type { Knex } from 'knex'

// Recovery runs across topics. Existing topic-first indexes cannot bound these
// three reads by pending IDs, the active height window, or an orphaned block.
const tableName = 'applied_transactions'
const indexes = {
  idx_applied_proof_page: ['proven', 'txid', 'firstSeenHeight'],
  idx_applied_proof_height: ['proven', 'blockHeight'],
  idx_applied_proof_block: ['blockHash', 'proven']
}

export async function up(knex: Knex): Promise<void> {
  if (String(knex.client.config.client).startsWith('mysql')) {
    // One atomic DDL statement. MySQL implicitly commits each ALTER.
    await knex.raw(`ALTER TABLE applied_transactions
      ADD INDEX idx_applied_proof_page (proven, txid, firstSeenHeight),
      ADD INDEX idx_applied_proof_height (proven, blockHeight),
      ADD INDEX idx_applied_proof_block (blockHash, proven)`)
    return
  }
  await knex.schema.alterTable(tableName, table => {
    for (const [name, columns] of Object.entries(indexes)) table.index(columns, name)
  })
}

export async function down(knex: Knex): Promise<void> {
  if (String(knex.client.config.client).startsWith('mysql')) {
    await knex.raw(`ALTER TABLE applied_transactions
      DROP INDEX idx_applied_proof_page,
      DROP INDEX idx_applied_proof_height,
      DROP INDEX idx_applied_proof_block`)
    return
  }
  await knex.schema.alterTable(tableName, table => {
    for (const [name, columns] of Object.entries(indexes)) table.dropIndex(columns, name)
  })
}
