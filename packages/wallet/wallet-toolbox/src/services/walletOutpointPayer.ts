import type { WalletInterface } from '@bsv/sdk'

// In-process binding only. A remote BRC-100 proxy must never receive the permission manager itself.
const receivers = new WeakMap<WalletInterface, (payer: WalletInterface) => void>()

export function registerOutpointPayerReceiver(
  wallet: WalletInterface,
  receiver: (payer: WalletInterface) => void
): void {
  receivers.set(wallet, receiver)
}

export function bindPermissionedOutpointPayer(wallet: WalletInterface, payer: WalletInterface): void {
  receivers.get(wallet)?.(payer)
}
