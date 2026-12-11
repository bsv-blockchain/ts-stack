export async function readTeranodeBody(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  limit: number,
  kind: 'request' | 'response'
): Promise<Uint8Array<ArrayBuffer>> {
  const reader = body.getReader()
  const cancelRead = () => {
    void reader.cancel().catch(() => undefined)
  }
  signal.addEventListener('abort', cancelRead, { once: true })
  if (signal.aborted) cancelRead()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    // Basic browser streams need only getReader(), without ReadableStream asyncIterator.
    const chunksFromReader = {
      [Symbol.asyncIterator]: () => ({
        next: async (): Promise<IteratorResult<Uint8Array>> => {
          const { done, value } = await reader.read()
          if (signal.aborted) throw new Error('Teranode read cancelled')
          return done ? { done: true, value: undefined } : { done: false, value }
        }
      })
    }
    for await (const value of chunksFromReader) {
      total += value.length
      if (total > limit) throw new Error(`Teranode ${kind} too large`)
      chunks.push(value)
    }
  } finally {
    cancelRead()
    signal.removeEventListener('abort', cancelRead)
    reader.releaseLock()
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  return bytes
}
