import { check, decodeCanonical, encodeCanonical, isMap, type EpicMap } from '../core/index.js'
import { bytes } from '../profiles/terms.js'
import type { DisclosureVerifier } from './policy.js'

export interface AuthenticatedEpicService {
  processBytes(peer: string, raw: Uint8Array, session?: string): Promise<Uint8Array>
}
export interface EpicRoutes {
  checkout: AuthenticatedEpicService
  swap?: AuthenticatedEpicService
  /** Resolve from the deployment's retained registration/attempt metadata, including spent codes. */
  isSwap?(code: Uint8Array): Promise<boolean>
  introduction?: AuthenticatedEpicService
  viewer?: AuthenticatedEpicService
  decisions?: AuthenticatedEpicService
  disclosure?: {
    verifier: DisclosureVerifier
    evaluate(request: EpicMap, presentation: Uint8Array): Promise<boolean>
  }
  /** A subject handles an independent counterparty request only after disclosure approval. */
  receivePolicy?: (peer: string, session: string, request: EpicMap) => Promise<EpicMap>
}
/** Optional dispatcher for a shared BRC-104 endpoint. Dedicated endpoints can mount any individual service. */
export class EpicServiceRouter implements AuthenticatedEpicService {
  constructor(readonly routes: EpicRoutes) {}
  async processBytes(peer: string, raw: Uint8Array, session?: string) {
    const m = decodeCanonical(raw)
    check(isMap(m), 'invalid EPIC message')
    const route = async (service: AuthenticatedEpicService | undefined) => {
      check(service, 'unsupported endpoint operation')
      return service.processBytes(peer, raw, session)
    }
    switch (m.op) {
      case 'invoice-start':
      case 'invoice-public':
        return route(this.routes.introduction)
      case 'invoice-view':
        return route(m.role === 'facilitator' ? this.routes.viewer : this.routes.introduction)
      case 'decision':
        return route(this.routes.decisions)
      case 'owner-next':
      case 'owner-read':
      case 'owner-sign':
      case 'owner-decline':
      case 'fill':
        return route(this.routes.swap)
      case 'policy':
        check(session && this.routes.receivePolicy, 'authenticated disclosure handler required')
        return encodeCanonical(await this.routes.receivePolicy(peer, session, m))
      case 'policy-poll':
      case 'disclose':
      case undefined: {
        check(session && this.routes.disclosure, 'authenticated certificate session required')
        const { verifier, evaluate } = this.routes.disclosure
        if (m.op === 'policy-poll') return encodeCanonical(await verifier.poll(session, peer, m))
        if (m.op === 'disclose')
          return encodeCanonical(await verifier.verify(session, peer, m, evaluate))
        await verifier.consent(session, peer, m)
        return encodeCanonical(m)
      }
      case 'prepare':
      case 'status':
        if (this.routes.swap && this.routes.isSwap && (await this.routes.isSwap(bytes(m.code, 20))))
          return route(this.routes.swap)
        return route(this.routes.checkout)
      default:
        return route(this.routes.checkout)
    }
  }
}
