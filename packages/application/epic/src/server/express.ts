import { EpicSizeError, MAX_BODY } from '../core/index.js'
import { MEDIA } from '../protocol/client.js'
// BRC-104 includes the CompactSize length in its encoded request-body budget.
export const epicAuthTransportLimits = Object.freeze({
  maxRequestBytes: MAX_BODY + 9,
  maxResponseBytes: MAX_BODY
})
/** Structural subset of auth-express-middleware's authenticated request; no Express runtime dependency. */
interface AuthenticatedRequest {
  method: string
  headers: Record<string, unknown>
  auth?: { identityKey: string }
  rawBody?: unknown
  body?: unknown
}
interface Reply {
  status(n: number): Reply
  set(name: string, value: string): Reply
  end(body?: Uint8Array): unknown
}
export function epicMiddleware(service: {
  processBytes(peer: string, raw: Uint8Array, session?: string): Promise<Uint8Array>
}) {
  return async (req: AuthenticatedRequest, res: Reply): Promise<void> => {
    if (req.method !== 'POST') {
      res.status(405).end()
      return
    }
    if (req.headers['content-type'] !== MEDIA) {
      res.status(415).end()
      return
    }
    const peer = req.auth?.identityKey
    if (typeof peer !== 'string' || !/^0[23][a-f0-9]{64}$/.test(peer)) {
      res.status(401).end()
      return
    }
    const raw = req.rawBody ?? req.body
    if (!ArrayBuffer.isView(raw) || !(raw instanceof Uint8Array)) {
      res.status(400).end()
      return
    }
    if (raw.byteLength > MAX_BODY) {
      res.status(413).end()
      return
    }
    try {
      const nonce = req.headers['x-bsv-auth-your-nonce']
      const bytes = await service.processBytes(
        peer,
        new Uint8Array(raw),
        typeof nonce === 'string' ? nonce : undefined
      )
      res.status(200).set('content-type', MEDIA).set('cache-control', 'no-store').end(bytes)
    } catch (error) {
      res.status(error instanceof EpicSizeError ? 413 : 400).end()
    }
  }
}
