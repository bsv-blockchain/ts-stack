import { execFileSync } from 'node:child_process'

// A cold process loads the packaged output, as an application does. These checks
// need `pnpm build`. They prove that the new subpath resolves in both module
// formats and that the ESM and CommonJS copies of the SDK share one registration.
describe('packaged synchronous crypto seam', () => {
  const run = (script: string): string =>
    execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: process.cwd(),
      encoding: 'utf8',
      timeout: 60_000
    })

  test.each(['esm', 'cjs'] as const)('%s resolves the public names and the conformance subpath', mode => {
    const load =
      mode === 'esm'
        ? 'const load = async name => await import(name)'
        : `import { createRequire } from 'node:module';
           const require = createRequire(import.meta.url);
           const load = async name => require(name)`
    const script = `
      import assert from 'node:assert/strict';
      ${load};
      const primitives = await load('@bsv/sdk/primitives');
      const root = await load('@bsv/sdk');
      for (const name of ['registerSyncCryptoBackend', 'unregisterSyncCryptoBackend', 'runWithoutSyncCryptoBackend', 'withSyncCryptoBackend', 'syncCryptoBackendFromNodeCrypto', 'SYNC_CRYPTO_OPERATIONS']) {
        assert.equal(typeof primitives[name] === 'undefined', false, name);
        assert.equal(root[name], primitives[name], name);
      }
      const conformance = await load('@bsv/sdk/primitives/SyncCryptoConformance');
      assert.equal(typeof conformance.runSyncCryptoConformance, 'function');
      const report = conformance.runSyncCryptoConformance(conformance.createJavaScriptSyncCryptoBackend(), { cases: 1, operations: ['sha256', 'signDigest'] });
      assert.deepEqual(report.failures, []);
    `
    expect(run(script)).toBe('')
  })

  test('the ESM and CommonJS copies of the SDK share one registration', () => {
    const script = `
      import assert from 'node:assert/strict';
      import { createRequire } from 'node:module';
      const require = createRequire(import.meta.url);
      const esm = await import('@bsv/sdk');
      const cjs = require('@bsv/sdk');
      assert.notEqual(esm.PrivateKey, cjs.PrivateKey);
      const reference = (await import('@bsv/sdk/primitives/SyncCryptoConformance')).createJavaScriptSyncCryptoBackend();
      let calls = 0;
      const spy = { ...reference, sha256: data => { calls++; return reference.sha256(data); } };
      esm.registerSyncCryptoBackend(spy);
      calls = 0; // the self-test calls the backend
      const digest = cjs.Hash.sha256([1, 2, 3]);
      assert.equal(calls, 1);
      assert.deepEqual(digest, esm.Hash.sha256([1, 2, 3]));
      assert.equal(calls, 2);
      cjs.unregisterSyncCryptoBackend(spy);
      cjs.Hash.sha256([1, 2, 3]);
      assert.equal(calls, 2);
    `
    expect(run(script)).toBe('')
  })
})
