/** Process in input order with one asynchronous operation in flight. Stop on the first failure. */
export function eachInOrder<T>(
  values: readonly T[],
  action: (value: T, index: number) => Promise<void>
): Promise<void> {
  return values.reduce<Promise<void>>(
    (previous, value, index) => previous.then(() => action(value, index)),
    Promise.resolve()
  )
}
