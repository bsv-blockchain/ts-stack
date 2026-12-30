---
release:
  '@bsv/brc100-ui-react-components': patch
---

Profile transfers preserve the amount entered in the selected unit, reject ambiguous formats and show the exact conversion before sending. Before signing, they check that the inbox the other profile reads accepts delivery without a recipient or delivery fee. They distinguish inbox delivery from wallet receipt. An interrupted send leaves a reminder to check both profiles before sending again. Receiving applies only to the selected payment and preserves confirmed receipts if the inbox refresh fails.

Spending requests show applied credits and the net amount. A payment description cannot turn an itemized purchase into a monthly limit request. The editor checks the amount and current permission before changing a limit.

## Migration

No API migration is required. Enable IndexedDB for profile transfers so the browser can record an interrupted send. Users with a legacy GDP preference must select GBP or another supported currency in Settings before sending.
