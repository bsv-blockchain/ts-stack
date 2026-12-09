---
release:
  '@bsv/webrtpay': minor
---

Adds an optional authenticated session codec and a knockless dial for callers that already know the recipient is present. Existing sessions and dials retain their defaults.

## Migration

No consumer migration is required. The new options are opt-in. A knockless offer may reveal ICE candidates before the recipient confirms presence.
