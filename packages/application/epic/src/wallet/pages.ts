/** Read the next wallet page only when the consumer asks for it, including after early exits. */
export function walletPages<T>(
  read: (cursor: number) => Promise<{ page: T; next?: number }>
): AsyncIterable<T> {
  return {
    [Symbol.asyncIterator]() {
      let cursor: number | undefined = 0
      return {
        async next(): Promise<IteratorResult<T>> {
          if (cursor === undefined) return { done: true, value: undefined }
          const result = await read(cursor)
          cursor = result.next
          return { done: false, value: result.page }
        }
      }
    }
  }
}
