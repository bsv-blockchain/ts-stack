import { parseOutputJSON, type LookupQuestion } from '@bsv/sdk'
import { readEpicQuestion } from './registration.js'
import type { EpicLookupService } from './service.js'

/** Mount on /lookup or a path-prefixed /lookup. The host owns routing, request timeouts and rate limits. */
export function epicLookupHandler(service: Pick<EpicLookupService, 'answer'>) {
  return async (request: Request): Promise<Response> => {
    const headers = { 'cache-control': 'no-store' }
    if (request.method !== 'POST')
      return new Response(null, { status: 405, headers: { ...headers, allow: 'POST' } })
    if (
      request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !==
      'application/json'
    ) {
      return new Response(null, { status: 415, headers })
    }
    const stream = request.body?.getReader()
    if (!stream) return new Response(null, { status: 400, headers })
    let question: LookupQuestion
    try {
      const decoder = new TextDecoder('utf-8', { fatal: true })
      let size = 0,
        text = ''
      while (true) {
        const chunk = await stream.read()
        if (chunk.done) break
        size += chunk.value.length
        if (size > 4096) {
          await stream.cancel()
          return new Response(null, { status: 413, headers })
        }
        text += decoder.decode(chunk.value, { stream: true })
      }
      question = parseOutputJSON(text + decoder.decode(), {
        bytes: 4096
      }) as unknown as LookupQuestion
      readEpicQuestion(question)
    } catch {
      return new Response(null, { status: 400, headers })
    } finally {
      stream.releaseLock()
    }
    try {
      return Response.json(await service.answer(question), { headers })
    } catch {
      return new Response(null, { status: 503, headers })
    }
  }
}
