/**
 * The `what` values of the request history notes that record a terminal
 * rejection. One list, so that the input quarantine replay and the dispute
 * reader cannot disagree on which notes are terminal evidence.
 */
export const ARC_SSE_TERMINAL_NOTE = 'arcSSETerminalRejection'
export const RECONCILE_TERMINAL_NOTE = 'proactiveTerminalReconciliation'
export const FAILED_PARENT_CASCADE_NOTE = 'failedParentCascade'
export const FAILED_PARENT_QUARANTINE_NOTE = 'proactiveFailedParentQuarantine'

/** Notes written from a verdict of the broadcast service or a status provider. */
export const PROVIDER_TERMINAL_NOTES: readonly string[] = [ARC_SSE_TERMINAL_NOTE, RECONCILE_TERMINAL_NOTE]

/**
 * The time for a terminal note that a task adds to a request it just read
 * under the write lock: now, and strictly later than every note the request
 * already has.
 *
 * The dispute reader decides by time whether a terminal note belongs to the
 * current rejection. A time taken before the write lock, or a tie in the same
 * millisecond, would let a note of the current rejection look older than the
 * end of an earlier one.
 */
export function terminalNoteWhen(notes: ReadonlyArray<{ when?: string }> | undefined): string {
  let latest = Date.now()
  for (const note of notes ?? []) {
    const at = note.when == null ? Number.NaN : Date.parse(note.when)
    if (at >= latest) latest = at + 1
  }
  return new Date(latest).toISOString()
}
