import { mapAwaitFromSync } from '../../utility/promiseFromSync'
import { type ValidListCertificatesArgs } from '@bsv/sdk/wallet/validationHelpers'
import { ListCertificatesResult, OriginatorDomainNameStringUnder250Bytes } from '@bsv/sdk'
import { StorageProvider } from '../StorageProvider'
import { TableCertificate } from '../schema/tables/TableCertificate'
import { AuthId, FindCertificatesArgs } from '../../sdk/WalletStorage.interfaces'
import { WERR_UNAUTHORIZED } from '../../sdk/WERR_errors'
import { Paged } from '../../sdk/types'

export async function listCertificates(
  storage: StorageProvider,
  auth: AuthId,
  vargs: ValidListCertificatesArgs,
  _originator?: OriginatorDomainNameStringUnder250Bytes
): Promise<ListCertificatesResult> {
  const paged: Paged = { limit: vargs.limit, offset: vargs.offset }

  const { userId } = auth
  const partial: Partial<TableCertificate> = {
    userId,
    isDeleted: false
  }

  if (vargs.partial != null) {
    const vp = vargs.partial
    if (vp.type) partial.type = vp.type
    if (vp.subject) partial.subject = vp.subject
    if (vp.serialNumber) partial.serialNumber = vp.serialNumber
    if (vp.certifier) partial.certifier = vp.certifier
    if (vp.revocationOutpoint) partial.revocationOutpoint = vp.revocationOutpoint
    if (vp.signature) partial.signature = vp.signature
  }

  const r = await storage.transaction(async trx => {
    const findCertsArgs: FindCertificatesArgs = {
      partial,
      certifiers: vargs.certifiers,
      types: vargs.types,
      paged,
      includeFields: true,
      trx
    }
    const certs = await storage.findCertificates(findCertsArgs)
    // A provider can prefetch fields by certificate ID alone. Bind both
    // return paths to the captured wallet before exposing values or keys.
    if (certs.some(cert => userId == null || cert.userId !== userId)) throw new WERR_UNAUTHORIZED()
    if (userId == null) return { totalCertificates: 0, certificates: [] }
    // Providers predating includeFields may only return certificate metadata.
    const certsWithFields = await Promise.all(
      certs.map(cert =>
        mapAwaitFromSync(
          () =>
            cert.fields ??
            storage.findCertificateFields({
              partial: { certificateId: cert.certificateId, userId },
              trx
            }),
          rows => {
            const fields = rows.filter(row => row.userId === userId && row.certificateId === cert.certificateId)
            return {
              ...cert,
              fields: Object.fromEntries(fields.map(f => [f.fieldName, f.fieldValue])),
              masterKeyring: Object.fromEntries(fields.map(f => [f.fieldName, f.masterKey]))
            }
          }
        )
      )
    )
    const r: ListCertificatesResult = {
      totalCertificates: 0,
      certificates: certsWithFields.map(cwf => ({
        type: cwf.type,
        subject: cwf.subject,
        serialNumber: cwf.serialNumber,
        certifier: cwf.certifier,
        revocationOutpoint: cwf.revocationOutpoint,
        signature: cwf.signature,
        fields: cwf.fields,
        verifier: cwf.verifier,
        keyring: cwf.masterKeyring
      }))
    }
    const offset = paged.offset ?? 0
    // BRC-100 totalCertificates is every certificate matching the criteria.
    // A short page has reached the end, so the total is the rows the offset
    // skipped plus this page. An empty page at a non-zero offset only proves
    // the offset is at or past the end, and a full page may continue, so both
    // use an unpaged stored count. Clear the page window explicitly so all
    // storage backends, including IndexedDB, count the full matching set.
    if (r.certificates.length < paged.limit && (r.certificates.length > 0 || offset === 0)) {
      r.totalCertificates = offset + r.certificates.length
    } else {
      r.totalCertificates = await storage.countCertificates({ ...findCertsArgs, paged: undefined })
    }
    return r
  })

  return r
}
