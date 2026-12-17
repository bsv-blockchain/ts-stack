import { defineConfig } from 'tsdown'
import { fileURLToPath } from 'node:url'

const sdkPeerExports = fileURLToPath(new URL('./sdk-peer-exports.ts', import.meta.url))

export default defineConfig({
  entry: '../src/index.mobile.ts',
  format: ['cjs', 'esm'],
  outDir: 'out',
  platform: 'neutral',
  target: 'es2022',
  fixedExtension: true,
  // Chunk file names carry no content hash, so a patch against a chunk keeps its
  // file path when that chunk changes.
  hash: false,
  dts: true,
  sourcemap: true,
  // Keep legal and annotation comments, debugger statements and source maps.
  // Local names are not mangled and code is not compressed (see `minify`).
  outputOptions(options, _format, { cjsDts }) {
    if (cjsDts) return options
    return {
      ...options,
      comments: { legal: true, annotation: true, jsdoc: false },
      codeSplitting: {
        groups: [
          { name: 'structured-json', test: id => id.endsWith('/storage/portable/Brc38StructuredJson.ts') },
          { name: 'private-idb-stage', test: id => id.endsWith('/storage/portable/Brc38PrivateIdbStage.ts') },
          { name: 'idb-import-journal', test: id => id.endsWith('/storage/portable/Brc38IdbImportJournal.ts') },
          { name: 'wallet-permissions', test: id => id.endsWith('/src/WalletPermissionsManager.ts') },
          { name: 'wallet-manager', test: id => id.endsWith('/src/CWIStyleWalletManager.ts') }
        ]
      }
    }
  },
  // The artifact stays readable and keeps its local names. Metro minifies the
  // application bundle, so library-side minification gives a React Native
  // consumer little. A downstream patch (patch-package, pnpm patch) can then
  // keep its context from one release to the next when the code near the patch
  // does not change. Mangled names changed on almost every build.
  minify: false,
  plugins: [
    {
      name: 'external-sdk-category-imports',
      resolveId: {
        order: 'pre',
        handler(id, importer) {
          if (importer === sdkPeerExports && (id === '@bsv/sdk' || id.startsWith('@bsv/sdk/'))) {
            // The SDK marks its other modules side-effect-free. Keep the
            // primitive barrel eager to retain its marked curve-entry setup.
            return { id, external: true, moduleSideEffects: id === '@bsv/sdk/primitives' }
          }
          if (id === '@bsv/sdk' && importer !== sdkPeerExports && !/\.d\.[cm]?ts$/.test(importer ?? '')) {
            return sdkPeerExports
          }
        }
      }
    }
  ],
  clean: true,
  tsconfig: '../tsconfig.mobile.json',
  deps: {
    neverBundle: true,
    // Keep only the used Argon2id fallback and its dependency closure. Metro
    // otherwise retains every export of the external Argon2/BLAKE2 modules.
    alwaysBundle: [/^@noble\/hashes(?:\/|$)/],
    onlyBundle: ['@noble/hashes'],
    onlyImport: ['@bsv/sdk', '@noble/hashes', 'hash-wasm', 'idb']
  },
  checks: {
    legacyCjs: false
  },
  failOnWarn: true
})
