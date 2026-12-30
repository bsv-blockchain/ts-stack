# BRC100 UI React Components

A library of reusable React components for building wallet UIs.

## Installation

```bash
npm install @bsv/brc100-ui-react-components
```

The host supplies `@bsv/sdk` (`^4.1.2`), `@bsv/wallet-toolbox-client`
(`^2.18.0 || ^3.0.0`), React 18 and React DOM 18. The browser entry works with
Vite and esbuild. Node imports and CommonJS consumers share the same React
context instances.

```tsx
import { UserInterface } from '@bsv/brc100-ui-react-components'

export function WalletScreen(props: React.ComponentProps<typeof UserInterface>) {
  return <UserInterface {...props} />
}
```

Run `pnpm typecheck`, `pnpm test`, `pnpm pack:check`, and `pnpm test:browser` from this workspace
to exercise the declarations, package entrypoints, and browser builds.

## Sending between profiles

Select the other profile and enter an amount in the displayed unit. Use the
local decimal separator and omit grouping. Enter whole sats, up to eight
decimal places for BSV, or up to two for USD, EUR and GBP. Testnet uses
test BSV or whole test sats. If no unit is configured, enter whole sats.

If you previously chose British pounds and the wallet asks you to choose
again, open **Settings** and select **GBP** under **Default currency**.
Return to **Transfers** and enter the amount in the displayed unit. The
wallet never treats an unrecognized preference as a different currency.

For fiat amounts, review the exact whole sats shown before sending. The
conversion must fit within the requested amount and display back to the
same cent. If a quote expires or the rate or unit changes, check the unit
and enter the amount again.

When you select **Send**, the wallet checks the same inbox the destination
profile reads. It only proceeds if the inbox accepts the transfer without
a delivery or recipient fee. Wallet fees can still apply. If the wallet says
**No payment was sent**, check the destination and try again later. Your
amount stays editable. Each new attempt checks the inbox again.

An inbox acknowledgement means the destination profile can check for the transfer.
Switch to that profile to receive it. The acknowledgement alone cannot show
whether its wallet has credited the funds.

If the transfer status is unknown, **do not send again**. Check the original in
both profiles. Receive it if it is still in the inbox. Only clear the reminder
after verifying receipt or cancellation. If neither is clear, ask for help
with the original transaction. Clearing the reminder never sends a payment.

This screen uses the standard encrypted PeerPay HTTP route once per approval.
An interrupted send leaves an IndexedDB reminder for that sender, destination
and network on this browser. The reminder contains a hashed scope and random
ID, without the signed transaction or amount. It survives reloads, but cannot
protect other browsers, devices or cleared site data. With Web Locks the
browser also prevents dismissal while another tab is sending. Storage access
is required before a send. This route has no receipt journal or safe replay
contract. The wallet remains the source of transaction history.

## Receiving a transfer

An empty inbox only describes incoming transfers. It cannot tell you whether a
previous send succeeded. If a receipt is unclear, check your wallet history
before taking another action. Do not ask for a second payment.

Choose **Transfer**, check the sender and amount under **Incoming transfers**, then
select **Receive**. Each selection applies only to that payment. If the wallet
cannot confirm it, check the wallet before deciding whether to receive a
payment on the refreshed list. **Refresh** never retries the receive action.

A receipt stays visible if the next list request fails. While this screen is
open, a confirmed output stays off the pending list even if the relay returns
it again. Distinct outputs stay separate if their message IDs match. Switching
profiles clears receipt details and discards late responses from the old inbox.
After a restart or profile change, check the wallet’s transaction history to
verify the original output. The screen does not persist a credit ledger.

## Reviewing app spending

Check the app name and **Total** before approving. A credit reduces what you
pay. **Spend once** approves the current payment. Choosing a monthly amount
lets the app spend up to that limit without asking each time. An itemized
payment stays a payment even if its description mentions a spending limit.
If the amount is invalid, deny the request and check with the app.

To change a limit, choose **Manage App** and open **Spending**. Enter the
new monthly amount in the displayed unit. A lower limit requires removing
the old one first. Cancel at the removal prompt to keep your current limit.
After removal, declining the new limit leaves the app without a saved limit.
Check the current limit before retrying an interrupted change.

## License

The license for the code in this repository is the Apache License 2.0.

[Apache License 2.0](./LICENSE)
