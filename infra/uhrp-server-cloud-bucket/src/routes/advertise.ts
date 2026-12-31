import { finalizeUpload, type FinalizedUpload } from '../utils/finalizeUpload'
import { createGoogleCloudStorage } from '../utils/googleCloudStorage';
import { Request, Response } from 'express';
import { log } from '../logger';
import { timingSafeEqual } from 'node:crypto';

const {
  ADMIN_TOKEN,
  HOSTING_DOMAIN,
  GCP_BUCKET_NAME
} = process.env

const storage = createGoogleCloudStorage()

interface AdvertiseRequest extends Request {
  body: FinalizedUpload
}

interface AdvertiseResponse {
  status: 'success' | 'error';
  code?: string;
  description?: string;
}

const advertiseHandler = async (req: AdvertiseRequest, res: Response<AdvertiseResponse>) => {
  const authorization = req.get('authorization')
  const suppliedToken = authorization?.startsWith('Bearer ')
    ? authorization.slice('Bearer '.length)
    : ''
  const configuredToken = typeof ADMIN_TOKEN === 'string' ? ADMIN_TOKEN : ''
  const tokenValid = configuredToken.length >= 32 &&
    suppliedToken.length === configuredToken.length &&
    timingSafeEqual(Buffer.from(suppliedToken), Buffer.from(configuredToken))
  if (!tokenValid) {
    return res.status(401).json({
      status: 'error',
      code: 'ERR_UNAUTHORIZED',
      description: 'Failed to advertise hosting commitment!'
    })
  }

  try {
    const { objectIdentifier } = req.body
    if (typeof objectIdentifier !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{1,128}$/.test(objectIdentifier)) {
      throw new Error('Invalid UHRP object identifier')
    }
    const hostingOrigin = new URL(
      typeof HOSTING_DOMAIN === 'string' && /^[a-z][a-z0-9+.-]*:\/\//i.test(HOSTING_DOMAIN)
        ? HOSTING_DOMAIN
        : `https://${HOSTING_DOMAIN ?? ''}`
    )
    if (
      hostingOrigin.protocol !== 'https:' || hostingOrigin.username !== '' ||
      hostingOrigin.password !== '' || hostingOrigin.pathname !== '/' ||
      hostingOrigin.search !== '' || hostingOrigin.hash !== ''
    ) throw new Error('HOSTING_DOMAIN must be a credential-free HTTPS origin')

    const name = 'cdn/' + objectIdentifier
    await finalizeUpload(storage.bucket(GCP_BUCKET_NAME as string).file(name), req.body, hostingOrigin.origin + '/' + name)
    res.status(200).json({ status: 'success' })
  } catch (error) {
    log.error({ operation: 'advertise.handle', outcome: 'error', err: error }, 'Error processing advertisement')
    res.status(500).json({
      status: 'error',
      code: 'ERR_INTERNAL',
      description: 'An internal error occurred while processing the request.'
    })
  }
}

export default {
  type: 'post',
  path: '/advertise',
  summary: 'Administrative endpoint to trigger UHRP advertisements when new files are uploaded.',
  parameters: {
    authorization: 'Bearer token in the Authorization header',
    uhrpUrl: 'The UHRP URL string to advertise',
    objectIdentifier: 'The ID of this contract',
    fileSize: 'The length of the file',
    objectGeneration: 'Optional decimal Cloud Storage object generation for this finalization'
  },
  exampleResponse: { status: 'success' },
  errors: ['ERR_UNAUTHORIZED'],
  func: advertiseHandler
}
