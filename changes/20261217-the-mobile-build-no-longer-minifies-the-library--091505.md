---
release:
  '@bsv/wallet-toolbox-mobile': patch
---

The mobile build no longer minifies the library output, so local variable and parameter names stay as they are in the source. Internal chunk files also have fixed names without a content hash. A downstream patch (patch-package or pnpm patch) keeps its context and its file path from one release to the next when the code near it does not change. The public API, exports, runtime behavior and source maps are unchanged. The published files are larger, but Metro minifies the application bundle, so the measured Metro size grows by about 0.3 percent.

## Migration

No application changes are required. If you keep a patch against the mobile build, regenerate it once after you update. Later releases keep its context.
