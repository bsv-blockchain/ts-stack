import { defineConfig } from 'vitest/config'

export default defineConfig({
  root: '..',
  // Core Jest temporarily stages CommonJS worker siblings next to hashWasm.ts and
  // Argon2idBackend.ts. Keep mobile coverage and mocks on the TypeScript sources.
  resolve: { extensions: ['.ts', '.mjs', '.js', '.mts', '.jsx', '.tsx', '.json'] },
  test: {
    environment: 'node',
    include: ['mobile/test/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: [
        'src/index.mobile.ts',
        'src/utility/hashWasm.ts',
        'src/services/chaintracker/chaintracks/Api/BlockHeaderApi.ts',
        'src/services/chaintracker/chaintracks/Api/BulkIngestorApi.ts',
        'src/services/chaintracker/chaintracks/Api/ChaintracksClientApi.ts'
      ],
      reportsDirectory: 'mobile/coverage',
      reporter: ['text', 'lcov'],
      thresholds: {
        lines: 100,
        branches: 100,
        functions: 100,
        statements: 100
      }
    }
  }
})
