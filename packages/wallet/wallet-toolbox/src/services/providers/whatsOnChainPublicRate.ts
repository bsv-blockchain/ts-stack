/** Minimum interval between keyless WhatsOnChain request starts: below the documented 3 requests/second. */
export const WOC_PUBLIC_MIN_REQUEST_INTERVAL_MSECS = 350

let requestTail: Promise<void> = Promise.resolve()
let nextRequestMsecs = 0

function abortReason(signal: AbortSignal): unknown {
  const reason: unknown = signal.reason
  return reason ?? new Error('WhatsOnChain request cancelled.')
}

/** Throw the signal's reason when the caller cancelled the work. */
export function throwIfWocAborted(signal?: AbortSignal): void {
  if (signal?.aborted === true) throw abortReason(signal)
}

/**
 * Wait `msecs`, or reject early with the signal's reason when the caller
 * cancels. Without a signal this is a plain timer.
 */
export async function waitOrAbort(msecs: number, signal?: AbortSignal): Promise<void> {
  throwIfWocAborted(signal)
  await new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const onAbort = (): void => {
      if (timer != null) clearTimeout(timer)
      reject(abortReason(signal as AbortSignal))
    }
    timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, msecs)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * The process-wide request-start scheduler for keyless WhatsOnChain traffic.
 *
 * Every keyless caller (ChainTracks ingest and the wallet `Services` UTXO,
 * header and chain-info lookups) waits here before it starts a request, so
 * their combined rate stays within the public allowance of one IP address.
 * Callers queue in arrival order, and starts are always at least
 * {@link WOC_PUBLIC_MIN_REQUEST_INTERVAL_MSECS} apart: no caller can shorten
 * the interval for the others.
 *
 * A caller whose `signal` aborts before its turn passes the turn to the next
 * caller without a request start, so cancelled work does not use the allowance.
 */
export async function waitForWhatsOnChainPublicRate(signal?: AbortSignal): Promise<void> {
  throwIfWocAborted(signal)
  let release!: () => void
  const previous = requestTail
  requestTail = new Promise<void>(resolve => {
    release = resolve
  })
  try {
    await previous
    throwIfWocAborted(signal)
    const delay = Math.max(0, nextRequestMsecs - Date.now())
    if (delay > 0) await waitOrAbort(delay, signal)
    nextRequestMsecs = Date.now() + WOC_PUBLIC_MIN_REQUEST_INTERVAL_MSECS
  } finally {
    release()
  }
}
