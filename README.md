# Fieldkey — Stage 1 local EVM wallet vault

A static, mobile-first Vite + TypeScript + viem app. It creates or imports an English BIP-39 phrase, encrypts it in the browser, derives `m/44'/60'/0'/0/i` addresses (index 0 is the master; 1 through 200 are sub-wallets), and reads native balances from an RPC.

Stage 1 is read-only after wallet setup. It contains no signing, sending, dispersing, minting, or sweeping feature. Signing and sending have separate interface-only modules for later stages.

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

## Development

- Node.js 22.12+ (or 20.19+)
- `npm install`
- `npm run dev`
- `npm test`
- `npm run build`

## Host over HTTPS

Vercel: push the project branch to a Git repository, import the repository in Vercel, choose Vite, set build command to `npm run build`, and output directory to `dist`. No environment variables are needed. Vercel provides HTTPS for the deployment URL. The `vercel.json` file sets the CSP and security headers.

For another static host, publish the contents of `dist/` and configure equivalent response headers from `vercel.json`. WebCrypto requires a secure context (HTTPS, or localhost during development).
