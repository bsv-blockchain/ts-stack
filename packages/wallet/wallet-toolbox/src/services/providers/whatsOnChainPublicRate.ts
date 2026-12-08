import { wait } from '../../utility/utilityHelpers'

/** Minimum interval between keyless WhatsOnChain request starts: below the documented 3 requests/second. */
export const WOC_PUBLIC_MIN_REQUEST_INTERVAL_MSECS = 350

let requestTail: Promise<void> = Promise.resolve()
let nextRequestMsecs = 0

/**
 * The process-wide request-start scheduler for keyless WhatsOnChain traffic.
 *
 * Every keyless caller (ChainTracks ingest and the wallet `Services` provider)
 * waits here before it starts a request, so their combined rate stays within the
 * public allowance of one IP address. Callers queue in arrival order.
 */
export async function waitForWhatsOnChainPublicRate(
  minRequestIntervalMsecs: number = WOC_PUBLIC_MIN_REQUEST_INTERVAL_MSECS
): Promise<void> {
  let release!: () => void
  const previous = requestTail
  requestTail = new Promise<void>(resolve => {
    release = resolve
  })
  await previous
  try {
    const delay = Math.max(0, nextRequestMsecs - Date.now())
    if (delay > 0) await wait(delay)
    nextRequestMsecs = Date.now() + minRequestIntervalMsecs
  } finally {
    release()
  }
}
