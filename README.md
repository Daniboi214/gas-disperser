# Disperse — EVM gas distributor

A Vercel-ready, client-side web app for distributing native coin to a list of wallets in one batch transaction. It uses the connected browser wallet. No private keys or recipient lists are sent to a server.

## Local development

- Node.js 20+
- `npm install`
- `npm run dev`

The app asks the connected wallet to deploy `NativeDisperser` once on each chain where you want to use it. The deployed address is saved in that browser's local storage by chain ID. Each distribution is one contract call and one wallet confirmation. Native coin has no ERC-20-style allowance; the batch transaction itself carries the total value.

## Use

1. Connect an EVM wallet and select the target network in the wallet.
2. Deploy the disperser on that network, or enter a contract address already deployed there.
3. Paste up to 200 recipient addresses, one per line (a CSV with `address` header also works).
4. Enter the native coin amount for each wallet and review the total.
5. Click **Review & disperse** and confirm the single batch transaction in the wallet.

All transfers succeed together or the transaction reverts. The contract rejects zero addresses and incorrect totals and keeps no funds. Each chain deployment is separate. Recipient lists and saved contract addresses are stored only in local browser memory/storage.

## Vercel

This is a static Vite app. Push the project to a Git repository connected to Vercel, import that repository, and use the detected Vite settings (build command `npm run build`, output directory `dist`). No Vercel environment variables are required. The frontend compiles the Solidity contract during the build.

## Scope and chain limits

Any EVM network supported by the connected wallet can be selected. Batch size is capped at 200; actual gas limits vary by chain. The app estimates gas before asking the wallet to send. A contract deployment transaction is needed once on each chain. Each later batch uses one wallet confirmation.

Review the contract and test on a testnet with small amounts before using a production network. The included contract is a minimal convenience contract and has not had an independent security audit.
