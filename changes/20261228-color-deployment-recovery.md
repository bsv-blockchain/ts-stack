---
release:
  '@bsv/color-permission-module': minor
---

Verify per-asset admission and spendability before crediting owned 1Color deployments. Wallet hosts can inspect pending deployments and retry the original signed transaction after an interruption.

## Migration

Handle pending admission as an already signed action. Use the host's pendingDeployments and retryDeployment methods to reconcile it without another issuance. Supply a durable store for recovery across restarts.
