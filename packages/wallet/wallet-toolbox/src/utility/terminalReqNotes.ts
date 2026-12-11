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
