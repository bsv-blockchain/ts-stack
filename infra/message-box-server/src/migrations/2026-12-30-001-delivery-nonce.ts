import type { Knex } from 'knex'

/** Existing deliveries and older writers leave this null until a conditional listing. */
export async function up(knex: Knex): Promise<void> {
  if (await knex.schema.hasColumn('messages', 'delivery_nonce')) return
  await knex.schema.alterTable('messages', table => {
    table.string('delivery_nonce', 64).nullable()
  })
}

export async function down(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasColumn('messages', 'delivery_nonce'))) return
  if ((await knex('messages').whereNotNull('delivery_nonce').first('messageId')) != null) {
    throw new Error('Cannot discard delivery revisions while bound messages remain')
  }
  await knex.schema.alterTable('messages', table => {
    table.dropColumn('delivery_nonce')
  })
}
