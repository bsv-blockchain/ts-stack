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

## Receiving a transfer

Choose **Transfer**, check the sender and amount under **Pending transfers**, then
select **Receive**. Each selection applies only to that payment. If the wallet
cannot confirm it, check the wallet before deciding whether to receive a
payment on the refreshed list. **Refresh** never retries the receive action.

A receipt stays visible if the next list request fails. While this screen is
open, a confirmed output stays off the pending list even if the relay returns
it again. Distinct outputs stay separate if their message IDs match. Switching
profiles clears receipt details and discards late responses from the old inbox.
After a restart or profile change, check the wallet’s transaction history to
verify the original output. The screen does not persist a credit ledger.

## License

The license for the code in this repository is the Apache License 2.0.

[Apache License 2.0](./LICENSE)
