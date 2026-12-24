---
release:
  '@bsv/overlay': patch
---

GASP completes a graph from the receiver's storage when an unproven output spends an output the receiver already holds. Such an input is not requested from the peer, so it is read from storage when the graph is validated and finalised, instead of failing with "Required input node for unproven parent not found".

## Migration

No consumer migration is required.
