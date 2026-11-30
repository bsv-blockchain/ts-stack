// A late network promise may resume before an overdue timer is dispatched.
const deadlines = new WeakMap<AbortSignal, { expires: number; abort: () => void }>()

export function throwIfAborted(signal?: AbortSignal): void {
  if (!signal) return
  const deadline = deadlines.get(signal)
  if (deadline && Date.now() >= deadline.expires) deadline.abort()
  if (signal.aborted) throw new Error('Service request cancelled or timed out')
}

export async function withDeadline<T>(
  msecs: number,
  operation: (signal: AbortSignal) => Promise<T>,
  parent?: AbortSignal
): Promise<T> {
  throwIfAborted(parent)
  const controller = new AbortController()
  const expires = Math.min(Date.now() + msecs, (parent && deadlines.get(parent)?.expires) ?? Infinity)
  let abort!: () => void
  const timeout = new Promise<never>((_, reject) => {
    abort = () => {
      controller.abort()
      reject(new Error('Service request cancelled or timed out'))
    }
  })
  deadlines.set(controller.signal, { expires, abort })
  const timer = setTimeout(abort, Math.max(0, expires - Date.now()))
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
