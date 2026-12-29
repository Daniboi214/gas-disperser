# Fieldkey — Stage 1 local EVM wallet vault

A static, mobile-first Vite + TypeScript + viem app. It creates or imports an English BIP-39 phrase, encrypts it in the browser, derives `m/44'/60'/0'/0/i` addresses (index 0 is the master; 1 through 200 are sub-wallets), and reads native balances from an RPC.

Stage 2 adds native gas dispersal from the master wallet through Multicall3 aggregate3Value. Minting and sweeping are not included.

The app checks RPC chain ID, non-empty bytecode at the canonical Multicall3 address, and the contract getChainId() value before previewing. Each candidate batch is simulated and gas-estimated before sending. OP Stack fee estimates call the GasPriceOracle predeploy and add 25% headroom for signature-size variation. Total and fee caps are checked before the typed SEND confirmation. Transaction hashes and recipients are stored locally to block overlapping retries while pending or uncertain. Sending is sequential; if a batch fails, later batches stop, while earlier batches may already have succeeded.

## Local behavior and security

- The phrase is encrypted with WebCrypto PBKDF2-HMAC-SHA-256 (600,000 iterations, random 16-byte salt) and AES-256-GCM (random 12-byte IV, 128-bit tag).
- Only the encrypted envelope is saved in `localStorage`. The password and plaintext phrase are not sent to a server, written to logs, or included in RPC requests.
- The seed is held in page memory only while unlocked. Lock, inactivity auto-lock, and tab-background events clear the app's in-memory byte buffer on a best-effort basis. Browser JavaScript cannot promise physical memory erasure.
- Balance checks send public addresses to the selected RPC. RPC operators can observe those addresses and your IP. Avoid provider API keys in RPC URLs on shared devices.
- The Vercel CSP serves only same-origin scripts and styles and permits HTTPS connections for RPC reads and user-entered RPCs. No analytics, external fonts, images, frames, or third-party scripts are used.
- Use a long, unique vault password and keep the displayed seed phrase offline. Deleting the encrypted browser copy cannot recover a lost phrase.

## Network presets

- Ethereum — chain ID `1`, native symbol `ETH`, RPC `https://ethereum-rpc.publicnode.com`, explorer `https://etherscan.io`. PublicNode documents this endpoint and identifies chain ID 1.
- Robinhood Chain — chain ID `4663`, native symbol `ETH`, RPC `https://rpc.mainnet.chain.robinhood.com/`, explorer `https://robinhoodchain.blockscout.com`.
- Ink — chain ID `57073`, native symbol `ETH`, RPC `https://rpc-gel.inkonchain.com`, explorer `https://explorer.inkonchain.com`.

Robinhood settings are from its [network connection docs](https://docs.robinhood.com/chain/connecting/); Ink settings are from its [network information docs](https://docs.inkonchain.com/general/network-information); Ethereum's RPC is from [PublicNode's Ethereum endpoint docs](https://ethereum.publicnode.com/). I also queried each RPC's `eth_chainId`; all three returned the expected ID. Public endpoints may rate-limit requests. Balance refresh uses small batches and exponential retries.

Stage 2 testnet presets: Ethereum Sepolia (11155111), RPC https://ethereum-sepolia-rpc.publicnode.com; Ink Sepolia (763373), RPC https://rpc-gel-sepolia.inkonchain.com; Robinhood Chain Testnet (46630), RPC https://rpc.testnet.chain.robinhood.com. The canonical Multicall3 registry lists Sepolia and Ink, but not Robinhood Chain; Robinhood testnet remains read-only and sending is blocked.

Network values are from [Robinhood docs](https://docs.robinhood.com/chain/connecting/), [Ink docs](https://docs.inkonchain.com/general/network-information), the [Ethereum Sepolia client registry](https://github.com/eth-clients/sepolia), and [PublicNode](https://ethereum.publicnode.com/). Deployment entries come from the [official Multicall3 registry](https://github.com/mds1/multicall3/blob/main/deployments.json). L2 fee estimation follows the [Optimism Gas Price Oracle reference](https://docs.optimism.io/app-developers/tools-sdks/data/oracles).

Live read-only testnet RPC verification and transaction submission could not be completed in the implementation environment. No testnet transaction was sent. The app performs chain ID, contract bytecode, and contract identity checks before a preview; confirm them there and start with a small test amount.

## Development

- Node.js 22.12+ (or 20.19+)
- `npm install`
- `npm run dev`
- `npm test`
- `npm run build`

## Host over HTTPS

Vercel: push the project branch to a Git repository, import the repository in Vercel, choose Vite, set build command to `npm run build`, and output directory to `dist`. No environment variables are needed. Vercel provides HTTPS for the deployment URL. The `vercel.json` file sets the CSP and security headers.

For another static host, publish the contents of `dist/` and configure equivalent response headers from `vercel.json`. WebCrypto requires a secure context (HTTPS, or localhost during development).
