---
release:
  '@bsv/brc100-ui-react-components': patch
---

Profile transfers preserve the amount entered in the selected unit, reject ambiguous formats and show the exact conversion before sending. They distinguish inbox delivery from wallet receipt. An interrupted send leaves a reminder to check both profiles before sending again. Receiving applies only to the selected payment and preserves confirmed receipts if the inbox refresh fails.

## Migration

No API migration is required. Enable IndexedDB for profile transfers so the browser can record an interrupted send. Users with a legacy GDP preference must select GBP or another supported currency in Settings before sending.
