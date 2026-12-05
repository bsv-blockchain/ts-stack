import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'

const expected = new Map([
  ['bdk-core.mjs', '8a6ad88d090215eaec01b7ef93f6e7000ec970a6958ffa370e3f73f1767ef52d'],
  ['bdk-core.wasm', '53f7e3621745aefcffb2486b08ca0a943cb9e7526711bd011bd68f8cda4907f9'],
  ['bdk-core.browser.mjs', '816eb3e292aa2fb9a11d2e5cd6a78b3000b29109cba3e8672666f50edfe04ff5'],
  ['bdk-core.umd.js', '9fd51fd29ab8da01e05c1a62a69a5e707cb04496328d9cd8480e2d708561f4b7'],
  ['bdk-core.umd.wasm', '1df3dc7b549f3b985dbdafde67bbbf613bcd5c3c8bc10da56dcf11b858dc42a9']
])

for (const [file, expectedHash] of expected) {
  const bytes = await readFile(new URL(`../src/wasm/${file}`, import.meta.url))
  const actualHash = createHash('sha256').update(bytes).digest('hex')
  if (actualHash !== expectedHash) {
    throw new Error(`${file} SHA-256 mismatch: expected ${expectedHash}, received ${actualHash}`)
  }
}

console.log(`Verified ${expected.size} pinned BDK artifacts`)
