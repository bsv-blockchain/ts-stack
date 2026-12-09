---
release:
  '@bsv/sdk': patch
---

HTTPWalletJSON deserializes a code 5 answer from internalizeAction as WERR_REVIEW_ACTIONS. The review is bound to the transaction bytes captured when the call is issued, so a later change to the caller's args does not rebind it, and the review does not accept tx or noSendChange.

## Migration

No consumer migration is required. Callers of internalizeAction that previously saw an invalid error-code exception for this answer now receive WERR_REVIEW_ACTIONS.
