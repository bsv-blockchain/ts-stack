// The payee has 30s to settle a request. Leave time to receive a signed
// response and retry once with the same payment within the receipt window.
export const PAID_RESPONSE_TIMEOUT_MS = 35_000
export const PAID_STATUS_TIMEOUT_MS = PAID_RESPONSE_TIMEOUT_MS + 10_000

// Each wallet query creates new paid providers. Only an authorized status
// quote can extend that operator's wait and the enclosing query, once each.
export const settlingProviders = new WeakSet<object>()

// A late network promise may resume before an overdue timer is dispatched.
const deadlines = new WeakMap<AbortSignal, { expires: number; expire: () => void; parent?: AbortSignal }>()

export function throwIfAborted(signal?: AbortSignal): void {
  if (!signal) return
  const deadline = deadlines.get(signal)
  if (deadline?.parent) throwIfAborted(deadline.parent)
  if (deadline && Date.now() >= deadline.expires) deadline.expire()
  if (signal.aborted) throw new Error('Service request cancelled or timed out')
}

export async function withDeadline<T>(
  msecs: number,
  operation: (signal: AbortSignal) => Promise<T>,
  parent?: AbortSignal,
  settling?: () => boolean
): Promise<T> {
  throwIfAborted(parent)
  const controller = new AbortController()
  const expires = Date.now() + msecs
  let abort!: () => void
  const timeout = new Promise<never>((_, reject) => {
    abort = () => {
      controller.abort()
      reject(new Error('Service request cancelled or timed out'))
    }
  })
  let extended = false
  const deadline = { expires, expire, parent }
  function expire(): void {
    if (!extended && settling?.()) {
      extended = true
      deadline.expires += PAID_STATUS_TIMEOUT_MS
      if (Date.now() < deadline.expires) {
        clearTimeout(timer)
        timer = setTimeout(expire, deadline.expires - Date.now())
        return
      }
    }
    abort()
  }
  deadlines.set(controller.signal, deadline)
  let timer = setTimeout(expire, Math.max(0, expires - Date.now()))
  parent?.addEventListener('abort', abort, { once: true })
  try {
    const result = await Promise.race([operation(controller.signal), timeout])
    throwIfAborted(controller.signal)
    return result
  } finally {
    parent?.removeEventListener('abort', abort)
    clearTimeout(timer)
    deadlines.delete(controller.signal)
  }
}
