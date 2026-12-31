---
release:
  '@bsv/overlay-express': minor
---

Adds optional network acceptance checks for Arcade and ARC so overlays can defer admission when a provider only acknowledges intake.

## Migration

No consumer migration is required. To opt in, set `requireNetworkAcceptance` on the engine configuration or Arcade provider and keep broadcast failures enabled.
