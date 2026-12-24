import { ListCertificatesArgs } from '@bsv/sdk'
import { sdk } from '../../../src/index.client'
import * as packedFields from '../../../src/storage/portable/Brc38NativePackedTextFieldsNode'
import * as packedSchema from '../../../src/storage/portable/Brc38NativePackedTextSchemaNode'
import * as packedText from '../../../src/storage/portable/Brc38NativePackedTextWalletNode'
import * as packedWallet from '../../../src/storage/portable/Brc38NativePackedWalletNode'
import { SnapshotResourceLimitError } from '../../../src/storage/snapshot/SnapshotResourceLimitError'
import { _tu, expectToThrowWERR, TestWalletNoSetup } from '../../utils/TestUtilsWalletStorage'

describe('listCertificates tests', () => {
  jest.setTimeout(99999999)

  const env = _tu.getEnv('test')
  const ctxs: TestWalletNoSetup[] = []
  let sqlite: TestWalletNoSetup

  beforeAll(async () => {
    if (env.runMySQL) ctxs.push(await _tu.createLegacyWalletMySQLCopy('listCertificatesTests'))
    if (env.runPostgres) ctxs.push(await _tu.createLegacyWalletPostgresCopy('listCertificatesTests'))
    sqlite = await _tu.createLegacyWalletSQLiteCopy('listCertificatesTests')
    ctxs.push(sqlite)
  })

  afterAll(async () => {
    for (const ctx of ctxs) {
      await ctx.storage.destroy()
    }
  })

  test('0 invalid params', async () => {
    for (const { wallet } of ctxs) {
      const invalidArgs: ListCertificatesArgs[] = [
        {
          certifiers: ['thisisnotbase64'],
          types: []
        }
        // Oh so many things to test...
      ]

      for (const args of invalidArgs) {
        await expectToThrowWERR(sdk.WERR_INVALID_PARAMETER, () => wallet.listCertificates(args))
      }
    }
  })

  test('1 certifier', async () => {
    for (const { wallet } of ctxs) {
      const tcs: { args: ListCertificatesArgs; count: number }[] = [
        {
          args: {
            certifiers: ['02cf6cdf466951d8dfc9e7c9367511d0007ed6fba35ed42d425cc412fd6cfd4a17'],
            types: [],
            limit: 1
          },
          count: 4
        },
        {
          args: {
            certifiers: ['02CF6CDF466951D8DFC9E7C9367511D0007ED6FBA35ED42D425CC412FD6CFD4A17'],
            types: [],
            limit: 10
          },
          count: 4
        },
        {
          args: {
            certifiers: [
              '02CF6CDF466951D8DFC9E7C9367511D0007ED6FBA35ED42D425CC412FD6CFD4A17',
              '03db7f9011443a17080e90dd97e370f246940420b07e2195f783a2be186c019722'
            ],
            types: [],
            limit: 10
          },
          count: 5
        }
      ]

      for (const tc of tcs) {
        const r = await wallet.listCertificates(tc.args)
        expect(r.certificates).toHaveLength(Math.min(tc.args.limit!, tc.count))
        expect(r.totalCertificates).toBe(tc.count)
      }
    }
  })

  test('reads fields once per page, keeps matching totals and keyrings across offsets', async () => {
    for (const { wallet, activeStorage } of ctxs) {
      const args = {
        certifiers: [],
        types: ['exOl3KM0dIJ04EW5pZgbZmPag6MdJXd3/a1enmUU/BA=']
      }
      const fieldReads: string[] = []
      const observe = ({ sql }: { sql: string }) => {
        if (/from [`"]certificate_fields[`"]/i.test(sql)) fieldReads.push(sql)
      }
      activeStorage.knex.on('query', observe)
      try {
        const full = await wallet.listCertificates({ ...args, limit: 2 })
        expect(full.totalCertificates).toBe(2)
        expect(full.certificates).toHaveLength(2)
        expect(fieldReads).toHaveLength(1)
        const last = await wallet.listCertificates({ ...args, limit: 2, offset: 1 })
        expect(last.totalCertificates).toBe(2)
        expect(last.certificates).toEqual(full.certificates.slice(1))
        expect(await wallet.listCertificates({ ...args, limit: 2, offset: 4 })).toEqual({
          certificates: [],
          totalCertificates: 2
        })
        expect(fieldReads).toHaveLength(2)
      } finally {
        activeStorage.knex.off('query', observe)
      }
    }
  })

  test('packed field reads split within one snapshot and keep the single-certificate limit', async () => {
    const { wallet, activeStorage } = sqlite
    const args = { certifiers: [], types: ['exOl3KM0dIJ04EW5pZgbZmPag6MdJXd3/a1enmUU/BA='] }
    const baseline = await wallet.listCertificates({ ...args, limit: 2 })
    expect(baseline.certificates).toHaveLength(2)
    try {
      // Each fixture certificate has one field and one key. Keep the real SQL rows
      // and packed allocation check, simulating only native storage and payloads.
      let bytes = 300_000
      jest.spyOn(packedWallet, 'withBrc38NativePackedWalletTransaction').mockImplementation((db, run) => run(db, true))
      jest.spyOn(packedSchema, 'hasBrc38NativePackedTextSchema').mockResolvedValue(true)
      jest
        .spyOn(packedText, 'hydrateBrc38NativePackedTextWalletRows')
        .mockImplementation(async (_db, _table, rows) => rows)
      jest
        .spyOn(packedFields, 'readBrc38NativePackedTextDescriptor')
        .mockImplementation(async (_db, input) =>
          input.table === 'certificateFields' ? { bytes, sha256: 'a'.repeat(64) } : undefined
        )
      const first = await wallet.listCertificates({ ...args, limit: 1 })
      const second = await wallet.listCertificates({ ...args, limit: 1, offset: 1 })
      const certificates = jest.spyOn(activeStorage, 'findCertificatesQuery')
      const fields = jest.spyOn(activeStorage, 'findCertificateFieldsQuery')
      const full = await wallet.listCertificates({ ...args, limit: 500 })
      expect(full).toEqual(baseline)
      expect(full.certificates).toEqual([...first.certificates, ...second.certificates])
      expect([first.totalCertificates, second.totalCertificates]).toEqual([2, 2])
      expect(fields).toHaveBeenCalledTimes(3)
      const snapshot = certificates.mock.calls[0][0].trx
      expect(snapshot).toBeDefined()
      for (const [query] of fields.mock.calls) expect(query.trx).toBe(snapshot)

      bytes = 600_000
      await expect(wallet.listCertificates({ ...args, limit: 1 })).rejects.toBeInstanceOf(SnapshotResourceLimitError)
      fields.mockClear()
      await expect(wallet.listCertificates({ ...args, limit: 2 })).rejects.toBeInstanceOf(SnapshotResourceLimitError)
      expect(fields).toHaveBeenCalledTimes(2)
    } finally {
      jest.restoreAllMocks()
    }
  })

  test('field read failures other than packed allocation limits propagate without retry', async () => {
    const failure = new sdk.WERR_INVALID_OPERATION('Certificate field data is unavailable')
    const fields = jest.spyOn(sqlite.activeStorage, 'findCertificateFieldsQuery').mockImplementation(() => {
      throw failure
    })
    try {
      await expect(sqlite.wallet.listCertificates({ certifiers: [], types: [], limit: 2 })).rejects.toBe(failure)
      expect(fields).toHaveBeenCalledTimes(1)
    } finally {
      fields.mockRestore()
    }
  })

  test('2 types', async () => {
    for (const { wallet } of ctxs) {
      const tcs: { args: ListCertificatesArgs; count: number }[] = [
        {
          args: {
            certifiers: [],
            types: ['exOl3KM0dIJ04EW5pZgbZmPag6MdJXd3/a1enmUU/BA='],
            limit: 1
          },
          count: 2
        },
        {
          args: {
            certifiers: [],
            types: ['exOl3KM0dIJ04EW5pZgbZmPag6MdJXd3/a1enmUU/BA='],
            limit: 10
          },
          count: 2
        },
        {
          args: {
            certifiers: [],
            types: [
              'exOl3KM0dIJ04EW5pZgbZmPag6MdJXd3/a1enmUU/BA=',
              'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=',
              'K94Qt3QJVntql3RVjl9hNmyNT2LweP8x+K+s7lJUg60='
            ],
            limit: 10
          },
          count: 9
        }
      ]

      for (const tc of tcs) {
        const r = await wallet.listCertificates(tc.args)
        expect(r.certificates).toHaveLength(Math.min(tc.args.limit!, tc.count))
        expect(r.totalCertificates).toBe(tc.count)
      }
    }
  })
})
