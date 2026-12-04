import { PrivateKey } from '@bsv/sdk/primitives'
import { WalletClient, ProtoWallet } from '@bsv/sdk/wallet'
import { encodeCode, decodeCode } from '@bsv/epic'
import { IndexedDbEpicStore, EpicWalletClient } from '@bsv/epic/wallet'
const unused = async () => {
  throw Error('unexpected network use')
}
window.exercise = async write => {
  const wallet = new WalletClient(new ProtoWallet(new PrivateKey(4)))
  const store = await IndexedDbEpicStore.open('epic persistent browser test')
  const options = {
    wallet,
    store,
    chain: { genesis: '90'.repeat(32), branch: 'browser-test' },
    verify: unused,
    resolve: unused,
    publish: unused
  }
  try {
    const client = await EpicWalletClient.connect(options),
      digest = Uint8Array.of(9, ...Array(19).fill(0))
    const stream = encodeCode(digest, 'epic-unsafe')
    if (decodeCode(stream).digest[0] !== 9) throw Error('URI round trip failed')
    if (write)
      await client.journal.transition(stream, '12'.repeat(32), [undefined], {
        kind: 'prepared',
        time: Date.now(),
        detail: { memo: 'browser receipt' }
      })
    const events = await client.journal.page(stream)
    const other = await EpicWalletClient.connect({
      ...options,
      wallet: new WalletClient(new ProtoWallet(new PrivateKey(6)))
    })
    return {
      revision: events[0]?.revision,
      memo: events[0]?.detail?.memo,
      other: (await other.journal.page(stream)).length
    }
  } finally {
    store.close()
  }
}
