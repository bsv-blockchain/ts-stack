import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'

const expected = new Map([
  ['bdk-core.mjs', '4aa385c0ee5759c92cc00b2f10a2cb6b047bc4b27d2d0013539a281388fef92e'],
  ['bdk-core.wasm', 'baf12858d1f2286085a9c1053e65347f8f7e25e5d00ffe0ebf34ce232a006b1c'],
  ['bdk-core.browser.mjs', '9a0f67471f91fb1a11face22b062899ff1f8e3be2d7a0ea7fbf3392928487fb9'],
  ['bdk-core.umd.js', '1d06845278af686feb19f56a4caf99f32a504d0f53beb7e47d928024eb7ef464'],
  ['bdk-core.umd.wasm', '4c86b7b60ca7ab0d057013476d01f1fa7365fc08f2945649350d89a309693228']
])

for (const [file, expectedHash] of expected) {
  const bytes = await readFile(new URL(`../src/wasm/${file}`, import.meta.url))
  const actualHash = createHash('sha256').update(bytes).digest('hex')
  if (actualHash !== expectedHash) {
    throw new Error(`${file} SHA-256 mismatch: expected ${expectedHash}, received ${actualHash}`)
  }
}

console.log(`Verified ${expected.size} pinned BDK artifacts`)
