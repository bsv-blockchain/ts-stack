import { Knex } from 'knex'
import {
  up as initialSchemaUp,
  down as initialSchemaDown
} from './migrations/2024-05-18-001-initial.js'
import {
  up as addBlockHeightColumnUp,
  down as addBlockHeightColumnDown
} from './migrations/2024-07-10-001-block-height.js'
import {
  up as addTransactionsTableUp,
  down as addTransactionsTableDown
} from './migrations/2024-07-17-001-transactions.js'
import {
  up as addedIndexesUp,
  down as addedIndexesDown
} from './migrations/2024-07-18-001-indexes.js'
import { up as enlargeUp, down as enlargeDown } from './migrations/2025-05-28-001-enlarge.js'
import {
  up as gaspPaginationSupportUp,
  down as gaspPaginationSupportDown
} from './migrations/2025-06-25-001-gasp-pagination-support.js'
import {
  up as fixScoreColumnTypeUp,
  down as fixScoreColumnTypeDown
} from './migrations/2025-07-22-001-fix-score-column-type.js'
import {
  up as utxoLookupIndexUp,
  down as utxoLookupIndexDown
} from './migrations/2025-11-11-001-utxo-lookup-index.js'
import {
  up as brc136BasmUp,
  down as brc136BasmDown
} from './migrations/2026-05-29-001-brc136-basm.js'
import {
  up as topicalUniquenessUp,
  down as topicalUniquenessDown
} from './migrations/2026-09-17-001-topical-uniqueness.js'
import { up as spentByUp, down as spentByDown } from './migrations/2026-09-20-001-spent-by.js'
import {
  up as widenSatoshisColumnUp,
  down as widenSatoshisColumnDown
} from './migrations/2026-11-22-001-widen-satoshis-column.js'
import {
  up as proofRecoveryIndexesUp,
  down as proofRecoveryIndexesDown
} from './migrations/2026-12-12-001-proof-recovery-indexes.js'

/**
 * An array of all migrations, in order.
 */
interface Migration {
  up: (knex: Knex) => Promise<void>
  down: (knex: Knex) => Promise<void>
}

const allMigrations: Migration[] = [
  { up: initialSchemaUp, down: initialSchemaDown },
  { up: addBlockHeightColumnUp, down: addBlockHeightColumnDown },
  { up: addTransactionsTableUp, down: addTransactionsTableDown },
  { up: addedIndexesUp, down: addedIndexesDown },
  { up: enlargeUp, down: enlargeDown },
  { up: gaspPaginationSupportUp, down: gaspPaginationSupportDown },
  { up: fixScoreColumnTypeUp, down: fixScoreColumnTypeDown },
  { up: utxoLookupIndexUp, down: utxoLookupIndexDown },
  { up: brc136BasmUp, down: brc136BasmDown },
  { up: topicalUniquenessUp, down: topicalUniquenessDown },
  { up: spentByUp, down: spentByDown },
  { up: widenSatoshisColumnUp, down: widenSatoshisColumnDown },
  { up: proofRecoveryIndexesUp, down: proofRecoveryIndexesDown }
]

export default allMigrations
