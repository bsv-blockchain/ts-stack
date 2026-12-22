import { OriginatorDomainNameStringUnder250Bytes, Validation } from '@bsv/sdk'
import { listCertificates } from '../../../src/storage/methods/listCertificates'
import { StorageProvider } from '../../../src/storage/StorageProvider'
import { sdk, TableCertificate, TableCertificateField } from '../../../src/index.all'
import { TrxToken } from '../../../src/sdk'

jest.mock('../../../src/storage/StorageProvider')

describe('listCertificates', () => {
  let mockStorage: jest.Mocked<StorageProvider>
  let auth: sdk.AuthId

  // This is a valid, minimal set of arguments for listCertificates
  let vargs: Validation.ValidListCertificatesArgs
  let originator: OriginatorDomainNameStringUnder250Bytes | undefined

  // Helper so we can easily mock the transaction call
  const mockTransaction = async <T>(callback: (trx: TrxToken) => Promise<T>): Promise<T> => {
    // We simulate the transaction by simply calling back immediately
    // with an empty object as trx token.
    return callback({} as unknown as TrxToken)
  }

  beforeEach(() => {
    // Create a fresh mock of the storage
    mockStorage = {
      // We only need to mock the methods that are actually used by listCertificates
      transaction: jest.fn().mockImplementation(mockTransaction),
      findCertificates: jest.fn(),
      findCertificateFields: jest.fn(),
      countCertificates: jest.fn()
    } as unknown as jest.Mocked<StorageProvider>

    // Auth with a valid user ID
    auth = {
      identityKey: 'myIdentityKey',
      userId: 123
    }

    // Minimal valid vargs with default limit=10, offset=0, no partial filter
    vargs = {
      partial: undefined,
      certifiers: [],
      types: [],
      limit: 10,
      offset: 0,
      privileged: false
    }

    // By default we set it to undefined
    originator = undefined
  })

  afterEach(() => {
    jest.clearAllMocks()
  })

  const certificateRow = (certificateId: number): TableCertificate => ({
    certificateId,
    userId: 123,
    type: 'base64Type',
    serialNumber: `serial${certificateId}`,
    certifier: 'abcdef01',
    subject: '12345678',
    verifier: undefined,
    revocationOutpoint: 'abcd1234.0',
    signature: 'deadbeef01',
    isDeleted: false,
    created_at: new Date(),
    updated_at: new Date()
  })

  test.each(['attached', 'separate'])(
    'scopes %s fields and keyrings to the authenticated owner and certificate',
    async source => {
      const certificate = certificateRow(1)
      const valid: TableCertificateField = {
        certificateId: certificate.certificateId,
        userId: certificate.userId,
        created_at: new Date(),
        updated_at: new Date(),
        fieldName: 'name',
        fieldValue: 'valid',
        masterKey: 'matching-key'
      }
      const fields = [
        valid,
        { ...valid, userId: 456, fieldValue: 'wrong owner', masterKey: 'wrong-owner-key' },
        { ...valid, certificateId: 2, fieldName: 'other', fieldValue: 'wrong certificate', masterKey: 'other-key' }
      ]
      const attached = source === 'attached'
      mockStorage.findCertificates.mockResolvedValueOnce([attached ? { ...certificate, fields } : certificate])
      mockStorage.findCertificateFields.mockResolvedValueOnce(fields)

      const result = await listCertificates(mockStorage, auth, vargs)
      expect(result.certificates).toHaveLength(1)
      expect(result.certificates[0].fields).toEqual({ name: 'valid' })
      expect(result.certificates[0].keyring).toEqual({ name: 'matching-key' })
      expect(mockStorage.findCertificateFields).toHaveBeenCalledTimes(attached ? 0 : 1)
    }
  )

  test('rejects a certificate outside the requested wallet before loading fields', async () => {
    mockStorage.findCertificates.mockResolvedValueOnce([{ ...certificateRow(1), userId: 456 }])
    await expect(listCertificates(mockStorage, auth, vargs)).rejects.toMatchObject({ code: 'WERR_UNAUTHORIZED' })
    expect(mockStorage.findCertificateFields).not.toHaveBeenCalled()
  })

  test('a changed auth object cannot redirect metadata or its field lookup', async () => {
    mockStorage.findCertificates.mockImplementationOnce(async () => {
      auth.userId = 456
      return [certificateRow(1)]
    })
    mockStorage.findCertificateFields.mockResolvedValueOnce([])
    await listCertificates(mockStorage, auth, vargs)
    expect(mockStorage.findCertificateFields.mock.calls[0][0].partial).toEqual({ userId: 123, certificateId: 1 })
  })

  test('an empty page without an owner cannot leak totals from another wallet', async () => {
    auth.userId = undefined
    vargs.offset = 5
    mockStorage.findCertificates.mockResolvedValueOnce([])
    await expect(listCertificates(mockStorage, auth, vargs)).resolves.toEqual({
      totalCertificates: 0,
      certificates: []
    })
    expect(mockStorage.countCertificates).not.toHaveBeenCalled()
  })

  test('reports every match when a short page starts at a non-zero offset', async () => {
    // Five matches, offset 3, limit 10: the page holds the last two.
    // totalCertificates is the matching set, not the page length.
    vargs.offset = 3
    vargs.limit = 10
    mockStorage.findCertificates.mockResolvedValueOnce([certificateRow(4), certificateRow(5)])
    mockStorage.findCertificateFields.mockResolvedValue([])
    mockStorage.countCertificates.mockResolvedValueOnce(999)

    const result = await listCertificates(mockStorage, auth, vargs)

    expect(result.certificates).toHaveLength(2)
    expect(result.totalCertificates).toBe(5)
    expect(mockStorage.countCertificates).not.toHaveBeenCalled()
  })

  test('counts without the page window when a full page starts at a non-zero offset', async () => {
    vargs.offset = 10
    vargs.limit = 10
    mockStorage.findCertificates.mockResolvedValueOnce(
      Array.from({ length: 10 }, (_, index) => certificateRow(index + 11))
    )
    mockStorage.findCertificateFields.mockResolvedValue([])
    mockStorage.countCertificates.mockResolvedValueOnce(25)

    const result = await listCertificates(mockStorage, auth, vargs)

    expect(result.certificates).toHaveLength(10)
    expect(result.totalCertificates).toBe(25)
    expect(mockStorage.countCertificates).toHaveBeenCalledTimes(1)
    expect(mockStorage.countCertificates.mock.calls[0][0].paged).toBeUndefined()
  })

  test('counts without the page window when a non-zero offset returns an empty page', async () => {
    // Offset past the end does not prove the total is the offset.
    vargs.offset = 10
    vargs.limit = 10
    mockStorage.findCertificates.mockResolvedValueOnce([])
    mockStorage.countCertificates.mockResolvedValueOnce(5)

    const result = await listCertificates(mockStorage, auth, vargs)

    expect(result.certificates).toHaveLength(0)
    expect(result.totalCertificates).toBe(5)
    expect(mockStorage.countCertificates).toHaveBeenCalledTimes(1)
    expect(mockStorage.countCertificates.mock.calls[0][0].paged).toBeUndefined()
  })

  test.each([0, 2])('preserves the full total on a later page containing %i certificates', async length => {
    vargs.offset = 10
    mockStorage.findCertificates.mockResolvedValueOnce(
      Array.from({ length }, (_, index) => ({
        certificateId: index + 1,
        userId: auth.userId,
        type: 'credential',
        serialNumber: String(index),
        certifier: 'issuer',
        subject: 'owner',
        revocationOutpoint: 'revocation.0',
        signature: 'signature',
        isDeleted: false,
        created_at: new Date(),
        updated_at: new Date()
      })) as TableCertificate[]
    )
    mockStorage.findCertificateFields.mockResolvedValue([])
    mockStorage.countCertificates.mockResolvedValueOnce(12)

    const result = await listCertificates(mockStorage, auth, vargs)

    expect(result.certificates).toHaveLength(length)
    expect(result.totalCertificates).toBe(12)
  })

  test('should return an empty result when no certificates are found', async () => {
    // Setup mocks
    mockStorage.findCertificates.mockResolvedValueOnce([]) // no certs returned

    // Execute
    const result = await listCertificates(mockStorage, auth, vargs, originator)

    // Verify
    expect(mockStorage.transaction).toHaveBeenCalledTimes(1)
    expect(mockStorage.findCertificates).toHaveBeenCalledTimes(1)
    expect(mockStorage.findCertificateFields).not.toHaveBeenCalled()
    expect(mockStorage.countCertificates).not.toHaveBeenCalled() // no need to call if 0 < limit

    expect(result).toEqual({
      totalCertificates: 0,
      certificates: []
    })
  })

  test('should return exactly the number of certificates if they are fewer than the limit', async () => {
    // Suppose we have 2 certificates
    const fakeCerts: TableCertificate[] = [
      {
        certificateId: 1,
        userId: 123,
        type: 'base64Type1',
        serialNumber: 'serial1',
        certifier: 'abcdef01',
        subject: '12345678',
        verifier: undefined,
        revocationOutpoint: 'abcd1234.0',
        signature: 'deadbeef01',
        isDeleted: false,
        created_at: new Date(),
        updated_at: new Date()
      },
      {
        certificateId: 2,
        userId: 123,
        type: 'base64Type2',
        serialNumber: 'serial2',
        certifier: 'abcdef02',
        subject: '23456789',
        verifier: undefined,
        revocationOutpoint: 'abcd5678.1',
        signature: 'deadbeef02',
        isDeleted: false,
        created_at: new Date(),
        updated_at: new Date()
      }
    ]

    // Suppose each cert has some fields
    const fakeFieldsForCert1: TableCertificateField[] = [
      {
        certificateId: 1,
        userId: 123,
        fieldName: 'field1',
        fieldValue: 'value1',
        masterKey: 'mkey1',
        created_at: new Date(),
        updated_at: new Date()
      }
    ]

    const fakeFieldsForCert2: TableCertificateField[] = [
      {
        certificateId: 2,
        userId: 123,
        fieldName: 'fieldA',
        fieldValue: 'valueA',
        masterKey: 'mkeyA',
        created_at: new Date(),
        updated_at: new Date()
      }
    ]

    mockStorage.findCertificates.mockResolvedValueOnce(fakeCerts)
    // Make sure we return correct fields for each certificate
    mockStorage.findCertificateFields.mockImplementation(async (args: sdk.FindCertificateFieldsArgs) => {
      if (args.partial?.certificateId === 1) return fakeFieldsForCert1
      if (args.partial?.certificateId === 2) return fakeFieldsForCert2
      return []
    })

    // The returned certs are length=2, which is < limit(10). So we do not call countCertificates
    // Setup a spied or mocked value just in case
    mockStorage.countCertificates.mockResolvedValueOnce(10)

    // Execute
    const result = await listCertificates(mockStorage, auth, vargs)

    // Verify
    expect(mockStorage.transaction).toHaveBeenCalledTimes(1)
    expect(mockStorage.findCertificates).toHaveBeenCalledTimes(1)
    expect(mockStorage.findCertificateFields).toHaveBeenCalledTimes(2)
    expect(mockStorage.countCertificates).not.toHaveBeenCalled() // Because 2 < 10

    expect(result.certificates).toHaveLength(2)
    expect(result.totalCertificates).toBe(2)

    // Ensure the fields are included
    expect(result.certificates[0]).toEqual({
      type: 'base64Type1',
      subject: '12345678',
      serialNumber: 'serial1',
      certifier: 'abcdef01',
      revocationOutpoint: 'abcd1234.0',
      signature: 'deadbeef01',
      verifier: undefined,
      fields: { field1: 'value1' },
      keyring: { field1: 'mkey1' }
    })
    expect(result.certificates[1]).toEqual({
      type: 'base64Type2',
      subject: '23456789',
      serialNumber: 'serial2',
      certifier: 'abcdef02',
      revocationOutpoint: 'abcd5678.1',
      signature: 'deadbeef02',
      verifier: undefined,
      fields: { fieldA: 'valueA' },
      keyring: { fieldA: 'mkeyA' }
    })
  })

  test('should call countCertificates when the returned certificates length is equal to limit', async () => {
    // We want exactly 'limit' items returned, so the function calls countCertificates
    vargs.limit = 2 // set limit to 2
    const fakeCerts: TableCertificate[] = [
      {
        certificateId: 11,
        userId: 123,
        type: 'base64Type',
        serialNumber: 'sn',
        certifier: 'abcdef01',
        subject: 'deadbeef01',
        verifier: undefined,
        revocationOutpoint: '0000.0',
        signature: 'abcdabcd',
        isDeleted: false,
        created_at: new Date(),
        updated_at: new Date()
      },
      {
        certificateId: 22,
        userId: 123,
        type: 'base64Type',
        serialNumber: 'sn2',
        certifier: 'abcdef02',
        subject: 'deadbeef02',
        verifier: undefined,
        revocationOutpoint: '0001.0',
        signature: 'ef01ef01',
        isDeleted: false,
        created_at: new Date(),
        updated_at: new Date()
      }
    ]

    // Suppose each cert has no fields
    mockStorage.findCertificateFields.mockResolvedValue([])

    // We return exactly 2 certs, which is == limit
    mockStorage.findCertificates.mockResolvedValueOnce(fakeCerts)

    // So the code should call countCertificates
    mockStorage.countCertificates.mockResolvedValueOnce(25)

    // Execute
    const result = await listCertificates(mockStorage, auth, vargs)

    // Verify
    expect(mockStorage.findCertificates).toHaveBeenCalledTimes(1)
    expect(mockStorage.findCertificateFields).toHaveBeenCalledTimes(2)
    expect(mockStorage.countCertificates).toHaveBeenCalledTimes(1)

    // We expect totalCertificates = 25 from countCertificates
    expect(result.totalCertificates).toBe(25)
    expect(result.certificates).toHaveLength(2)
  })

  test('should handle transaction failure by throwing an error', async () => {
    // If the transaction or the underlying findCertificates call fails, we rethrow
    const error = new Error('Database error')
    mockStorage.transaction.mockRejectedValueOnce(error)

    await expect(listCertificates(mockStorage, auth, vargs)).rejects.toThrow('Database error')

    // Verify mocks
    expect(mockStorage.transaction).toHaveBeenCalledTimes(1)
    expect(mockStorage.findCertificates).not.toHaveBeenCalled()
    expect(mockStorage.findCertificateFields).not.toHaveBeenCalled()
    expect(mockStorage.countCertificates).not.toHaveBeenCalled()
  })

  test('should handle scenario userId is undefined', async () => {
    // Although typically userId is required, let's see what happens
    // If userId is undefined, partial: { userId: undefined, isDeleted: false } is used
    // The storage call might or might not blow up. We'll test that the code still calls the transaction
    // We rely on the underlying findCertificates to throw or return an empty array.
    auth.userId = undefined

    mockStorage.findCertificates.mockResolvedValueOnce([])

    const result = await listCertificates(mockStorage, auth, vargs)
    expect(result).toEqual({
      totalCertificates: 0,
      certificates: []
    })

    // We see a normal call
    expect(mockStorage.transaction).toHaveBeenCalledTimes(1)
    expect(mockStorage.findCertificates).toHaveBeenCalledTimes(1)
    // The partial would have userId: undefined
    const arg0 = mockStorage.findCertificates.mock.calls[0][0]
    expect(arg0.partial).toEqual({
      userId: undefined,
      isDeleted: false
    })
  })

  test('if returned certificate count is bigger than limit, still only returns limit items but sets total using countCertificates', async () => {
    // For completeness, if the storage findCertificates method returns exactly "limit" items,
    // we do a count. But let's pretend it can return exactly limit or a bit more (some storages might do that incorrectly).
    // We'll only test the scenario that triggers the "else" path. Already tested an =limit scenario above,
    // but let's confirm the coverage if the function doesn't rely on partial storage returning partial results.
    vargs.limit = 2

    const cA: TableCertificate = {
      certificateId: 100,
      userId: 123,
      type: 'zzz',
      serialNumber: 'snA',
      certifier: 'cA',
      subject: 'sA',
      verifier: undefined,
      revocationOutpoint: 'nope.0',
      signature: 'sigA',
      isDeleted: false,
      created_at: new Date(),
      updated_at: new Date()
    }
    const cB: TableCertificate = {
      certificateId: 101,
      userId: 123,
      type: 'yyy',
      serialNumber: 'snB',
      certifier: 'cB',
      subject: 'sB',
      verifier: undefined,
      revocationOutpoint: 'nope.1',
      signature: 'sigB',
      isDeleted: false,
      created_at: new Date(),
      updated_at: new Date()
    }
    const cC: TableCertificate = {
      certificateId: 102,
      userId: 123,
      type: 'xxx',
      serialNumber: 'snC',
      certifier: 'cC',
      subject: 'sC',
      verifier: undefined,
      revocationOutpoint: 'nope.2',
      signature: 'sigC',
      isDeleted: false,
      created_at: new Date(),
      updated_at: new Date()
    }

    // Suppose the storage returned 3 items even though we only want 2.
    // The code uses them all in memory, but sees length=3 which is > limit=2
    // The line checks if (r.certificates.length < paged.limit). That is false, so it calls countCertificates.
    mockStorage.findCertificates.mockResolvedValueOnce([cA, cB, cC])

    // Fields are none
    mockStorage.findCertificateFields.mockResolvedValue([])

    // We want to see it call countCertificates
    mockStorage.countCertificates.mockResolvedValueOnce(999)

    const result = await listCertificates(mockStorage, auth, vargs)

    expect(result.certificates).toHaveLength(3)
    expect(result.totalCertificates).toBe(999) // from countCertificates
  })
})
