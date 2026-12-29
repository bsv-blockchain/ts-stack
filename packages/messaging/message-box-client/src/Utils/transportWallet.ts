import type { WalletInterface } from '@bsv/sdk/wallet/Wallet.interfaces'

// Transport-level maximumPayment also applies to permission quotes. Restrict the
// underlying wallet separately so an HTTP 402 challenge cannot create a payment.
export function transportWallet(wallet: WalletInterface): WalletInterface {
  return new Proxy(wallet, {
    get(target, property) {
      if (
        property === 'createAction' ||
        property === 'signAction' ||
        property === 'abortAction' ||
        property === 'internalizeAction'
      ) {
        return () => Promise.reject(new Error('PeerPay recovery transport cannot move funds'))
      }
      const value = Reflect.get(target, property, target)
      return typeof value === 'function' ? value.bind(target) : value
    }
  })
}
