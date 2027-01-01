import { formatEther, parseEther, type Address } from 'viem';
import { assertRpcChainId, createReadClient, getRpcChainId, isRpcTimeoutError } from './chain/readOnly';
import { MULTICALL3_ADDRESS, multicallIdentityAbi, isSupportedMulticallChain, isVerifiedMulticallCode, calculateAmounts, encodeBatch, enforceLimits, selectRange, splitBatches, type Transfer } from './operations/disperse';
import { estimateBatchFee, estimateTransactionFee } from './operations/fees';
import { createLocalSigner } from './operations/signing';
import { sendPreparedTransaction } from './operations/sending';
import { hasUnresolvedSend, readHistory, writeRecord, type DisperseRecord } from './operations/history';
import { mapWithConcurrency, planSweep } from './operations/retrieve';
import { english, generateMnemonic } from 'viem/accounts';
import { decryptSeedPhrase, encryptSeedPhrase, parseEncryptedVault, VAULT_STORAGE_KEY } from './lib/vault';
import { deriveWalletAddresses, isValidMnemonic, MAX_SUBWALLETS, normalizeMnemonic, type WalletAddress } from './wallet/derivation';
import './style.css';

type ChainConfig = { id: number; name: string; rpcUrl: string; symbol: string; explorerUrl: string; preset?: boolean };
type BalanceRow = { value?: bigint; error?: 'rate-limit' | 'rpc' | 'timeout'; loading?: boolean };
type Mode = 'welcome' | 'setup' | 'unlock' | 'dashboard';
type DashboardTab = 'wallets' | 'gas' | 'mint' | 'nfts' | 'sell';
type RetrieveRow = { index: number; address: Address; balance: bigint; estimatedFee: bigint; buffer: bigint; amount: bigint; skippedReason?: string; gas?: bigint; maxFeePerGas?: bigint; priorityFee?: bigint };

const PRESETS: ChainConfig[] = [
  { id: 1, name: 'Ethereum', rpcUrl: 'https://ethereum-rpc.publicnode.com', symbol: 'ETH', explorerUrl: 'https://etherscan.io', preset: true },
  { id: 4663, name: 'Robinhood Chain', rpcUrl: 'https://rpc.mainnet.chain.robinhood.com/', symbol: 'ETH', explorerUrl: 'https://robinhoodchain.blockscout.com', preset: true },
  { id: 57073, name: 'Ink', rpcUrl: 'https://rpc-gel.inkonchain.com', symbol: 'ETH', explorerUrl: 'https://explorer.inkonchain.com', preset: true },
  { id: 11155111, name: 'Ethereum Sepolia', rpcUrl: 'https://ethereum-sepolia-rpc.publicnode.com', symbol: 'ETH', explorerUrl: 'https://sepolia.etherscan.io', preset: true },
  { id: 763373, name: 'Ink Sepolia', rpcUrl: 'https://rpc-gel-sepolia.inkonchain.com', symbol: 'ETH', explorerUrl: 'https://explorer-sepolia.inkonchain.com', preset: true },
  { id: 46630, name: 'Robinhood Chain Testnet', rpcUrl: 'https://rpc.testnet.chain.robinhood.com', symbol: 'ETH', explorerUrl: 'https://explorer.testnet.chain.robinhood.com', preset: true },
];
const CHAINS_KEY = 'fieldkey.chains.v1';
const PRESET_RPC_OVERRIDES_KEY = 'fieldkey.preset-rpc-overrides.v1';
const COUNT_KEY = 'fieldkey.subwallet-count.v1';
const AUTOLOCK_KEY = 'fieldkey.auto-lock-minutes.v1';
const app = document.querySelector<HTMLDivElement>('#app');
if (!app) throw new Error('App root is missing.');

let mode: Mode = hasVault() ? 'unlock' : 'welcome';
let setupKind: 'create' | 'import' = 'create';
let pendingPhrase = '';
let unlockedPhraseBytes: Uint8Array | null = null;
let walletRows: WalletAddress[] = [];
let subwalletCount = readNumber(COUNT_KEY, 20, 1, MAX_SUBWALLETS);
let selectedChainId = readNumber('fieldkey.selected-chain.v1', 1, 1, Number.MAX_SAFE_INTEGER);
let autoLockMinutes = readNumber(AUTOLOCK_KEY, 5, 1, 60);
let presetRpcOverrides = readPresetRpcOverrides();
let customChains = readCustomChains();
let balances = new Map<string, BalanceRow>();
let balanceRequest = 0;
let busy = false;
let statusText = '';
let statusKind: 'info' | 'error' = 'info';
let idleTimer = 0;
let dispersePreview: { chainId: number; rpcUrl: string; transfers: Transfer[]; batches: ReturnType<typeof encodeBatch>[]; total: bigint; fees: bigint; masterAfter: bigint; feesByBatch: Awaited<ReturnType<typeof estimateBatchFee>>[] } | null = null;
let disperseBusy = false;
let activeTab: DashboardTab = 'wallets';
let retrievePreview: RetrieveRow[] | null = null;
let retrievePreviewContext: { chainId: number; rpcUrl: string } | null = null;
let retrieveBusy = false;
let retrieveAll = true;
let retrieveResults: { index: number; address: Address; status: string; hash?: string; message?: string }[] = [];

function storageGet(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function readNumber(key: string, fallback: number, min: number, max: number): number {
  const value = Number(storageGet(key));
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}
function hasVault(): boolean { return Boolean(storageGet(VAULT_STORAGE_KEY)); }
function chainList(): ChainConfig[] { return [...PRESETS.map(chain => ({ ...chain, rpcUrl: presetRpcOverrides[chain.id] ?? chain.rpcUrl })), ...customChains]; }
function activeChain(): ChainConfig { return chainList().find(chain => chain.id === selectedChainId) ?? PRESETS[0]!; }
function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
}
function setStatus(message: string, kind: 'info' | 'error' = 'info'): void {
  statusText = message;
  statusKind = kind;
  const node = document.querySelector<HTMLElement>('[data-status]');
  if (node) {
    node.textContent = message;
    node.className = `status ${kind}`;
  }
}
function messageFor(error: unknown): string {
  if (isRpcTimeoutError(error)) return 'RPC timed out, try again.';
  if (error instanceof Error) return error.message;
  return 'Something went wrong. Please try again.';
}

function readPresetRpcOverrides(): Record<number, string> {
  try {
    const raw: unknown = JSON.parse(storageGet(PRESET_RPC_OVERRIDES_KEY) ?? '{}');
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const result: Record<number, string> = {};
    for (const [key, value] of Object.entries(raw)) {
      const id = Number(key);
      if (!Number.isSafeInteger(id) || typeof value !== 'string') continue;
      try { result[id] = validHttpsUrl(value, 'RPC URL'); } catch { /* Ignore invalid stored overrides. */ }
    }
    return result;
  } catch { return {}; }
}
function wipePhraseBytes(): void {
  unlockedPhraseBytes?.fill(0);
  unlockedPhraseBytes = null;
  walletRows = [];
  balances.clear();
  balanceRequest++;
}
function phraseFromMemory(): string {
  if (!unlockedPhraseBytes) throw new Error('Wallet is locked.');
  return new TextDecoder().decode(unlockedPhraseBytes);
}
function refreshDerivedRows(): void {
  const phrase = phraseFromMemory();
  walletRows = deriveWalletAddresses(phrase, subwalletCount);
}
function lockWallet(): void {
  if (mode !== 'dashboard') return;
  window.clearTimeout(idleTimer);
  wipePhraseBytes();
  mode = 'unlock';
  statusText = 'Wallet locked.';
  statusKind = 'info';
  render();
}
function armIdleTimer(): void {
  window.clearTimeout(idleTimer);
  if (mode === 'dashboard') idleTimer = window.setTimeout(lockWallet, autoLockMinutes * 60_000);
}

function readCustomChains(): ChainConfig[] {
  try {
    const value: unknown = JSON.parse(storageGet(CHAINS_KEY) ?? '[]');
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is ChainConfig => item && Number.isSafeInteger(item.id) && item.id > 0 &&
      typeof item.name === 'string' && typeof item.rpcUrl === 'string' && typeof item.symbol === 'string' && typeof item.explorerUrl === 'string' &&
      item.rpcUrl.startsWith('https://'));
  } catch { return []; }
}

function render(): void {
  document.title = mode === 'dashboard' ? 'Wallets — Fieldkey' : 'Fieldkey — Local wallet vault';
  if (mode === 'welcome') return renderWelcome();
  if (mode === 'setup') return renderSetup();
  if (mode === 'unlock') return renderUnlock();
  renderDashboard();
}

function renderWelcome(): void {
  app!.innerHTML = `
    <main class="page narrow">
      <header class="brand"><span class="brand-icon">F</span><span>FIELDKEY</span><span class="local-pill">LOCAL ONLY</span></header>
      <section class="welcome card">
        <p class="eyebrow">STAGE 1 · WALLET VAULT</p>
        <h1>Your keys stay<br><em>on this device.</em></h1>
        <p class="lede">Create or import an English BIP-39 phrase, encrypt it locally, and view your EVM wallet addresses and balances.</p>
        <div class="actions vertical">
          <button class="button primary" data-action="create">Create a new wallet <span>↗</span></button>
          <button class="button secondary" data-action="import">Import a seed phrase</button>
        </div>
        <div class="security-note"><span class="shield">⌑</span><p>No wallet connection, server, analytics, or third-party scripts. The seed is encrypted in this browser.</p></div>
      </section>
      <footer>FIELDKEY <span>READ-ONLY WALLET VIEW</span></footer>
    </main>`;
  app!.querySelector('[data-action="create"]')?.addEventListener('click', () => { setupKind = 'create'; pendingPhrase = ''; mode = 'setup'; render(); });
  app!.querySelector('[data-action="import"]')?.addEventListener('click', () => { setupKind = 'import'; pendingPhrase = ''; mode = 'setup'; render(); });
}

function renderSetup(): void {
  const phraseSection = pendingPhrase
    ? `<div class="phrase-grid">${pendingPhrase.split(' ').map((word, index) => `<div class="phrase-word"><small>${index + 1}</small><span>${escapeHtml(word)}</span></div>`).join('')}</div>
       <label class="check-row"><input type="checkbox" id="phrase-saved" /> <span>I wrote this phrase down somewhere private and offline.</span></label>`
    : setupKind === 'create'
      ? `<div class="empty-phrase"><span class="spark">✳</span><p>Generate a fresh 24-word phrase with your device’s secure random number generator.</p><button class="button primary" id="generate-phrase">Generate phrase</button></div>`
      : `<label for="import-phrase">Seed phrase</label><textarea id="import-phrase" rows="4" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Enter your 12, 15, 18, 21, or 24 words"></textarea><button class="button secondary full" id="validate-phrase">Validate phrase</button>`;
  app!.innerHTML = `
    <main class="page narrow">
      <header class="brand"><span class="brand-icon">F</span><span>FIELDKEY</span><span class="local-pill">LOCAL ONLY</span></header>
      <section class="card setup-card">
        <button class="back-link" data-action="back">← Back</button>
        <p class="eyebrow">${setupKind === 'create' ? 'NEW WALLET' : 'IMPORT WALLET'}</p>
        <h1>${pendingPhrase ? 'Record your phrase' : setupKind === 'create' ? 'Create wallet' : 'Import phrase'}</h1>
        <p class="lede">${pendingPhrase ? 'This is the only time the phrase is shown. Store it offline before continuing.' : setupKind === 'create' ? 'Your phrase is generated on this device.' : 'Only English BIP-39 phrases are supported in this stage.'}</p>
        ${phraseSection}
        ${pendingPhrase ? `<form id="save-wallet" class="password-form">
          <label for="new-password">Vault password <span>12+ characters</span></label><input id="new-password" type="password" autocomplete="new-password" minlength="12" required />
          <label for="confirm-password">Confirm password</label><input id="confirm-password" type="password" autocomplete="new-password" minlength="12" required />
          <button class="button primary full" type="submit" ${busy ? 'disabled' : ''}>${busy ? 'Encrypting locally…' : 'Encrypt and open wallet'}</button>
          <p class="microcopy">PBKDF2-HMAC-SHA-256 · 600,000 rounds · AES-256-GCM</p>
        </form>` : ''}
        <p class="status ${statusKind}" data-status role="status">${escapeHtml(statusText)}</p>
      </section>
      <footer>KEEP YOUR SEED PHRASE PRIVATE <span>NO RECOVERY SERVICE</span></footer>
    </main>`;
  app!.querySelector('[data-action="back"]')?.addEventListener('click', () => { pendingPhrase = ''; statusText = ''; mode = 'welcome'; render(); });
  app!.querySelector<HTMLButtonElement>('#generate-phrase')?.addEventListener('click', () => {
    pendingPhrase = generateMnemonic(english, 256);
    statusText = '';
    render();
  });
  app!.querySelector<HTMLButtonElement>('#validate-phrase')?.addEventListener('click', () => {
    const input = app!.querySelector<HTMLTextAreaElement>('#import-phrase')?.value ?? '';
    const normalized = normalizeMnemonic(input);
    if (!isValidMnemonic(normalized)) return setStatus('That phrase is not a valid English BIP-39 phrase.', 'error');
    pendingPhrase = normalized;
    statusText = '';
    render();
  });
  app!.querySelector<HTMLFormElement>('#save-wallet')?.addEventListener('submit', event => {
    event.preventDefault();
    void saveWallet();
  });
}

async function saveWallet(): Promise<void> {
  if (!pendingPhrase) return;
  const password = app!.querySelector<HTMLInputElement>('#new-password')?.value ?? '';
  const confirmation = app!.querySelector<HTMLInputElement>('#confirm-password')?.value ?? '';
  const acknowledged = app!.querySelector<HTMLInputElement>('#phrase-saved')?.checked ?? false;
  if (!acknowledged) return setStatus('Write the phrase down offline before saving.', 'error');
  if (password.length < 12) return setStatus('Use a password with at least 12 characters.', 'error');
  if (password !== confirmation) return setStatus('The passwords do not match.', 'error');
  busy = true;
  render();
  let phrase = pendingPhrase;
  try {
    const encrypted = await encryptSeedPhrase(phrase, password);
    localStorage.setItem(VAULT_STORAGE_KEY, JSON.stringify(encrypted));
    unlockedPhraseBytes = new TextEncoder().encode(phrase);
    phrase = '';
    pendingPhrase = '';
    walletRows = deriveWalletAddresses(phraseFromMemory(), subwalletCount);
    mode = 'dashboard';
    statusText = 'Wallet encrypted and unlocked on this device.';
    statusKind = 'info';
  } catch (error) {
    statusText = messageFor(error);
    statusKind = 'error';
  } finally {
    phrase = '';
    busy = false;
  }
  render();
  if (mode === 'dashboard') { armIdleTimer(); void loadBalances(); }
}

function renderUnlock(): void {
  app!.innerHTML = `
    <main class="page narrow">
      <header class="brand"><span class="brand-icon">F</span><span>FIELDKEY</span><span class="local-pill">LOCAL ONLY</span></header>
      <section class="card unlock-card">
        <p class="eyebrow">ENCRYPTED LOCAL VAULT</p>
        <h1>Unlock your<br><em>wallets.</em></h1>
        <p class="lede">Enter the password used to encrypt this seed on this device.</p>
        <form id="unlock-wallet" class="password-form">
          <label for="unlock-password">Vault password</label><input id="unlock-password" type="password" autocomplete="current-password" required />
          <button class="button primary full" type="submit" ${busy ? 'disabled' : ''}>${busy ? 'Decrypting locally…' : 'Unlock'}</button>
        </form>
        <p class="status ${statusKind}" data-status role="status">${escapeHtml(statusText)}</p>
        <button class="danger-link" data-action="delete">Delete encrypted wallet from this device</button>
      </section>
      <footer>YOUR PASSWORD IS NEVER SENT <span>NO WALLET CONNECTION</span></footer>
    </main>`;
  app!.querySelector<HTMLFormElement>('#unlock-wallet')?.addEventListener('submit', event => { event.preventDefault(); void unlockWallet(); });
  app!.querySelector('[data-action="delete"]')?.addEventListener('click', deleteWallet);
}

async function unlockWallet(): Promise<void> {
  const password = app!.querySelector<HTMLInputElement>('#unlock-password')?.value ?? '';
  const serialized = storageGet(VAULT_STORAGE_KEY);
  if (!serialized) { mode = 'welcome'; render(); return; }
  busy = true;
  render();
  let phrase = '';
  try {
    phrase = await decryptSeedPhrase(parseEncryptedVault(serialized), password);
    if (!isValidMnemonic(phrase)) throw new Error('The decrypted phrase is not a valid supported BIP-39 phrase.');
    unlockedPhraseBytes = new TextEncoder().encode(phrase);
    walletRows = deriveWalletAddresses(phrase, subwalletCount);
    mode = 'dashboard';
    statusText = '';
    statusKind = 'info';
  } catch (error) {
    statusText = messageFor(error);
    statusKind = 'error';
  } finally {
    phrase = '';
    busy = false;
  }
  render();
  if (mode === 'dashboard') { armIdleTimer(); void loadBalances(); }
}

function deleteWallet(): void {
  if (!window.confirm('Delete the encrypted seed phrase from this device? This cannot be undone here. Make sure you have your offline backup.')) return;
  wipePhraseBytes();
  pendingPhrase = '';
  try { localStorage.removeItem(VAULT_STORAGE_KEY); } catch { /* Storage may already be unavailable. */ }
  mode = 'welcome';
  statusText = '';
  render();
}

function renderDashboard(): void {
  const chain = activeChain();
  const optionHtml = chainList().map(item => `<option value="${item.id}" ${item.id === chain.id ? 'selected' : ''}>${escapeHtml(item.name)} · ${item.id}</option>`).join('');
  const rowsHtml = walletRows.map(wallet => {
    const key = `${chain.id}:${wallet.address.toLowerCase()}`;
    const result = balances.get(key);
    const amount = result?.value !== undefined ? `${escapeHtml(formatEther(result.value))} <small>${escapeHtml(chain.symbol)}</small>`
      : result?.error === 'rate-limit' ? '<span class="balance-error">Rate limited</span>'
      : result?.error === 'timeout' ? '<span class="balance-error">RPC timeout</span>'
      : result?.error === 'rpc' ? '<span class="balance-error">RPC unavailable</span>'
      : result?.loading ? '<span class="skeleton">Loading</span>' : `<span class="muted">— ${escapeHtml(chain.symbol)}</span>`;
    return `<article class="wallet-row">
      <div class="wallet-index"><span class="index-number">${String(wallet.index).padStart(3, '0')}</span><span>${wallet.index === 0 ? 'Master wallet' : `Sub-wallet ${wallet.index}`}</span></div>
      <div class="wallet-address"><code>${escapeHtml(wallet.address)}</code><button class="copy-address" type="button" data-copy="${escapeHtml(wallet.address)}" aria-label="Copy address">Copy</button></div>
      <div class="wallet-balance">${amount}</div>
    </article>`;
  }).join('');
  const rpcHost = (() => { try { return new URL(chain.rpcUrl).host; } catch { return 'Custom RPC'; } })();
  const explorerHref = (() => { try { const url = new URL(chain.explorerUrl); return url.protocol === 'https:' ? escapeHtml(url.href) : ''; } catch { return ''; } })();
  app!.innerHTML = `
    <main class="page dashboard">
      <header class="dash-header"><a class="brand" href="#"><span class="brand-icon">F</span><span>FIELDKEY</span><span class="local-pill">LOCAL ONLY</span></a><div class="header-actions"><span class="lock-indicator"><i></i>UNLOCKED</span><button class="button small secondary" data-action="lock">Lock now</button></div></header>
      <section class="dash-intro"><div><p class="eyebrow">STAGE 3 · LOCAL WALLET TOOLS</p><h1>Your wallet<br><em>family.</em></h1><p class="lede">Keys remain on this device. Choose a tool below.</p></div><div class="chain-card"><label for="chain-select">NETWORK</label><select id="chain-select" ${disperseBusy || retrieveBusy || busy ? 'disabled' : ''}>${optionHtml}</select><p>RPC · ${escapeHtml(rpcHost)}</p>${explorerHref ? `<a class="explorer-link" href="${explorerHref}" target="_blank" rel="noreferrer">Open explorer ↗</a>` : ''}</div></section>
      <section class="controls card">
        <form id="count-form" class="count-control"><label for="subwallet-count">SUB-WALLETS</label><div class="count-input"><button type="button" data-count="down" aria-label="Decrease count">−</button><input id="subwallet-count" inputmode="numeric" type="number" min="1" max="${MAX_SUBWALLETS}" value="${subwalletCount}"/><button type="button" data-count="up" aria-label="Increase count">+</button></div><button class="button secondary" type="submit">Update list</button></form>
        <div class="control-separator"></div>
        <div class="auto-lock-control"><label for="auto-lock">AUTO-LOCK</label><select id="auto-lock"><option value="1" ${autoLockMinutes === 1 ? 'selected' : ''}>1 minute</option><option value="5" ${autoLockMinutes === 5 ? 'selected' : ''}>5 minutes</option><option value="15" ${autoLockMinutes === 15 ? 'selected' : ''}>15 minutes</option><option value="30" ${autoLockMinutes === 30 ? 'selected' : ''}>30 minutes</option><option value="60" ${autoLockMinutes === 60 ? 'selected' : ''}>60 minutes</option></select></div>
        <button class="button secondary refresh-button" id="refresh-balances" ${busy ? 'disabled' : ''}>${busy ? 'Checking…' : '↻ Refresh balances'}</button>
      </section>
      <nav class="app-tabs" role="tablist" aria-label="Wallet tools">
        ${(['wallets', 'gas', 'mint', 'nfts', 'sell'] as DashboardTab[]).map(tab => `<button type="button" role="tab" data-tab="${tab}" aria-selected="${activeTab === tab}">${tab === 'nfts' ? 'NFTs' : tab[0]!.toUpperCase() + tab.slice(1)}</button>`).join('')}
      </nav>
      <div class="tab-panel" role="tabpanel" data-tab-panel="wallets" ${activeTab !== 'wallets' ? 'hidden' : ''}>
      <section class="wallet-list card"><div class="list-heading"><div><span class="eyebrow">DERIVATION PATH</span><code>m/44'/60'/0'/0/i</code></div><span class="result-count">${walletRows.length} addresses</span></div>
        <div class="wallet-rows">${rowsHtml}</div>
      </section>
      </div>
      <div class="tab-panel" role="tabpanel" data-tab-panel="gas" ${activeTab !== 'gas' ? 'hidden' : ''}>
      <section class="disperse card">
        <p class="eyebrow">STAGE 2 · NATIVE GAS DISPERSER</p><h2>Fund sub-wallets</h2>
        <p class="microcopy">Master wallet (index 0) sends native currency through the verified Multicall3 contract. Each batch is simulated before any send.</p>
        <form id="disperse-form" class="disperse-form">
          <div class="form-grid"><label>First sub-wallet<input id="disperse-start" type="number" min="1" max="${subwalletCount}" value="1" required></label><label>Last sub-wallet<input id="disperse-end" type="number" min="1" max="${subwalletCount}" value="${subwalletCount}" required></label></div>
          <label>Amount per wallet (${escapeHtml(chain.symbol)})<input id="disperse-amount" inputmode="decimal" placeholder="0.001" required></label>
          <label class="check-row"><input id="disperse-topup" type="checkbox"><span>Only top up wallets to this target balance</span></label>
          <div class="form-grid"><label>Maximum total spend (${escapeHtml(chain.symbol)})<input id="disperse-max-total" inputmode="decimal" value="0.05" required></label><label>Maximum fee (${escapeHtml(chain.symbol)})<input id="disperse-max-fee" inputmode="decimal" value="0.005" required></label></div>
          <button class="button primary" type="submit" ${disperseBusy ? 'disabled' : ''}>${disperseBusy ? 'Preparing preview…' : 'Preview disperse'}</button>
        </form>
        ${renderDispersePreview(chain)}
        ${renderDisperseHistory(chain)}
      </section>
      <section class="retrieve card">
        <p class="eyebrow">RETRIEVE</p><h2>Sweep ETH to master</h2>
        <p class="microcopy">Each selected sub-wallet sends its available ETH to the master wallet. Fees include the chain's L2 data cost where applicable, plus a 25% fee buffer.</p>
        <p class="sweep-warning">Sweeping ETH leaves no gas in those wallets to move any NFTs. NFTs stay in their current wallets.</p>
        <form id="retrieve-form" class="disperse-form">
          <label class="check-row"><input id="retrieve-all" type="checkbox" ${retrieveAll ? 'checked' : ''}><span>Retrieve from all sub-wallets</span></label>
          <div class="form-grid"><label>First sub-wallet<input id="retrieve-start" type="number" min="1" max="${subwalletCount}" value="1" ${retrieveAll ? 'disabled' : ''} required></label><label>Last sub-wallet<input id="retrieve-end" type="number" min="1" max="${subwalletCount}" value="${subwalletCount}" ${retrieveAll ? 'disabled' : ''} required></label></div>
          <button class="button secondary" type="submit" ${retrieveBusy ? 'disabled' : ''}>${retrieveBusy ? 'Estimating…' : 'Preview retrieve'}</button>
        </form>
        ${renderRetrievePreview(chain)}
        ${renderRetrieveHistory(chain)}
      </section>
      </div>
      ${(['mint', 'nfts', 'sell'] as DashboardTab[]).map(tab => `<section class="coming-card card" data-tab-panel="${tab}" ${activeTab !== tab ? 'hidden' : ''}><p class="eyebrow">${tab.toUpperCase()}</p><h2>Coming soon</h2><p class="microcopy">This section will be added in a later stage.</p></section>`).join('')}
      <section class="add-chain card" ${activeTab !== 'wallets' ? 'hidden' : ''}><button class="add-chain-toggle" id="toggle-chain">${showAddChain ? '− Hide add-chain form' : '+ Add chain'}</button>
        ${chain.preset ? `<div class="preset-rpc"><h3>Preset RPC endpoint</h3><p class="microcopy">Use a provider URL you trust. It is saved in this browser's local storage and is not encrypted. The chain ID and Multicall3 runtime hash are checked again before dispersal.</p><form id="preset-rpc-form" class="chain-form"><div class="form-field"><label for="preset-rpc-url">RPC URL for ${escapeHtml(chain.name)}</label><input id="preset-rpc-url" type="url" inputmode="url" value="${escapeHtml(chain.rpcUrl)}" required></div><button class="button secondary" type="submit" ${busy ? 'disabled' : ''}>${busy ? 'Checking RPC…' : 'Verify and save RPC'}</button>${presetRpcOverrides[chain.id] ? '<button class="button secondary" id="reset-preset-rpc" type="button">Use preset default</button>' : ''}</form></div>` : ''}
        ${showAddChain ? `<form id="add-chain-form" class="chain-form">
          <div class="form-field"><label for="new-chain-name">Name</label><input id="new-chain-name" required maxlength="40" placeholder="My EVM chain" /></div>
          <div class="form-field"><label for="new-chain-rpc">HTTPS RPC URL</label><input id="new-chain-rpc" required type="url" inputmode="url" placeholder="https://rpc.example" /></div>
          <div class="form-grid"><div class="form-field"><label for="new-chain-id">Chain ID</label><input id="new-chain-id" required type="number" min="1" step="1" /></div><div class="form-field"><label for="new-chain-symbol">Symbol</label><input id="new-chain-symbol" required maxlength="12" placeholder="ETH" /></div></div>
          <div class="form-field"><label for="new-chain-explorer">Explorer URL <span>optional</span></label><input id="new-chain-explorer" type="url" inputmode="url" placeholder="https://explorer.example" /></div>
          <button class="button primary" type="submit" ${busy ? 'disabled' : ''}>${busy ? 'Checking RPC…' : 'Check and add chain'}</button>
          <p class="microcopy">The RPC must report the same chain ID. RPC requests include public wallet addresses only. Avoid RPC URLs containing private API keys on shared devices.</p>
        </form>` : ''}
      </section>
      <section class="privacy-strip"><span class="shield">⌑</span><p>The encrypted seed stays in this browser. RPCs receive public addresses and transactions only. Mint and NFT sale tools are coming soon.</p><button class="danger-link" data-action="delete">Delete wallet</button></section>
      <p class="status ${statusKind}" data-status role="status">${escapeHtml(statusText)}</p>
      <footer>FIELDKEY <span>PBKDF2 · AES-GCM · WEBCRYPTO</span></footer>
    </main>`;

  app!.querySelector('[data-action="lock"]')?.addEventListener('click', lockWallet);
  app!.querySelector('[data-action="delete"]')?.addEventListener('click', deleteWallet);
  app!.querySelector<HTMLSelectElement>('#chain-select')?.addEventListener('change', event => {
    selectedChainId = Number((event.currentTarget as HTMLSelectElement).value);
    dispersePreview = null; retrievePreview = null; retrievePreviewContext = null;
    try { localStorage.setItem('fieldkey.selected-chain.v1', String(selectedChainId)); } catch { /* Optional preference. */ }
    balances.clear(); render(); void loadBalances();
  });
  app!.querySelector<HTMLFormElement>('#count-form')?.addEventListener('submit', event => {
    event.preventDefault();
    const next = Number(app!.querySelector<HTMLInputElement>('#subwallet-count')?.value);
    if (!Number.isInteger(next) || next < 1 || next > MAX_SUBWALLETS) return setStatus(`Choose 1 to ${MAX_SUBWALLETS} sub-wallets.`, 'error');
    subwalletCount = next;
    try { localStorage.setItem(COUNT_KEY, String(next)); } catch { /* Optional preference. */ }
    try { refreshDerivedRows(); balances.clear(); render(); void loadBalances(); }
    catch (error) { setStatus(messageFor(error), 'error'); }
  });
  app!.querySelectorAll<HTMLButtonElement>('[data-count]').forEach(button => button.addEventListener('click', () => {
    const field = app!.querySelector<HTMLInputElement>('#subwallet-count');
    if (field) field.value = String(Math.max(1, Math.min(MAX_SUBWALLETS, Number(field.value) + (button.dataset.count === 'up' ? 1 : -1))));
  }));
  app!.querySelector<HTMLSelectElement>('#auto-lock')?.addEventListener('change', event => {
    autoLockMinutes = Number((event.currentTarget as HTMLSelectElement).value);
    try { localStorage.setItem(AUTOLOCK_KEY, String(autoLockMinutes)); } catch { /* Optional preference. */ }
    armIdleTimer();
  });
  app!.querySelector('#refresh-balances')?.addEventListener('click', () => { void loadBalances(); });
  app!.querySelector<HTMLFormElement>('#disperse-form')?.addEventListener('submit', event => { event.preventDefault(); void prepareDisperse(); });
  app!.querySelector<HTMLButtonElement>('#confirm-disperse')?.addEventListener('click', () => { void confirmDisperse(); });
  app!.querySelector<HTMLFormElement>('#retrieve-form')?.addEventListener('submit', event => { event.preventDefault(); void prepareRetrieve(); });
  app!.querySelector<HTMLInputElement>('#retrieve-all')?.addEventListener('change', event => {
    retrieveAll = (event.currentTarget as HTMLInputElement).checked; retrievePreview = null; render();
  });
  app!.querySelector<HTMLButtonElement>('#confirm-retrieve')?.addEventListener('click', () => { void confirmRetrieve(); });
  app!.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach(button => button.addEventListener('click', () => {
    const next = button.dataset.tab as DashboardTab;
    if (['wallets', 'gas', 'mint', 'nfts', 'sell'].includes(next)) { activeTab = next; render(); }
  }));
  app!.querySelector('#toggle-chain')?.addEventListener('click', () => { showAddChain = !showAddChain; render(); });
  app!.querySelector<HTMLFormElement>('#add-chain-form')?.addEventListener('submit', event => { event.preventDefault(); void addChain(); });
  app!.querySelector<HTMLFormElement>('#preset-rpc-form')?.addEventListener('submit', event => { event.preventDefault(); void savePresetRpc(); });
  app!.querySelector<HTMLButtonElement>('#reset-preset-rpc')?.addEventListener('click', () => {
    delete presetRpcOverrides[chain.id];
    dispersePreview = null; retrievePreview = null; retrievePreviewContext = null;
    try { localStorage.setItem(PRESET_RPC_OVERRIDES_KEY, JSON.stringify(presetRpcOverrides)); } catch { setStatus('Could not save the RPC setting in this browser.', 'error'); }
    balances.clear(); render(); void loadBalances();
  });
  app!.querySelectorAll<HTMLButtonElement>('[data-copy]').forEach(button => button.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(button.dataset.copy ?? ''); button.textContent = 'Copied'; window.setTimeout(() => { button.textContent = 'Copy'; }, 1200); }
    catch { setStatus('Clipboard access is unavailable. You can select the address text to copy it.', 'error'); }
  }));
}

let showAddChain = false;

function renderDispersePreview(chain: ChainConfig): string {
  if (!dispersePreview) return '';
  const preview = dispersePreview;
  const arbL1Included = preview.feesByBatch.some(item => item.l1IncludedInGasEstimate);
  const confirmButton = `<div class="confirm-box"><p>Type <strong>SEND</strong> to confirm these ${preview.transfers.length} transfers. Every batch sends from the master wallet.</p><input id="disperse-confirm-text" autocomplete="off" aria-label="Type SEND to confirm" placeholder="Type SEND"><button class="button primary" id="confirm-disperse">Confirm and send</button></div>`;
  return `<div class="disperse-preview"><h3>Review before sending</h3><dl><div><dt>Chain</dt><dd>${escapeHtml(chain.name)} (${chain.id})</dd></div><div><dt>Wallet count</dt><dd>${preview.transfers.length} · ${preview.batches.length} batch(es)</dd></div><div><dt>Total amount</dt><dd>${escapeHtml(formatEther(preview.total))} ${escapeHtml(chain.symbol)}</dd></div><div><dt>Estimated total fee</dt><dd>${escapeHtml(formatEther(preview.fees))} ${escapeHtml(chain.symbol)}</dd></div><div><dt>Estimated master balance after</dt><dd>${escapeHtml(formatEther(preview.masterAfter))} ${escapeHtml(chain.symbol)}</dd></div></dl>${arbL1Included ? '<p class="microcopy">Arbitrum estimate includes L2 execution and L1 data fee; no separate L1 fee is added.</p>' : preview.feesByBatch.some(item => item.l1Fee > 0n) ? `<p class="microcopy">Includes estimated L2 data fee: ${escapeHtml(formatEther(preview.feesByBatch.reduce((sum, item) => sum + item.l1Fee, 0n)))} ${escapeHtml(chain.symbol)} (with 25% headroom).</p>` : ''}${confirmButton}</div>`;
}

function renderDisperseHistory(chain: ChainConfig): string {
  const records = readHistory(localStorage).filter(row => row.chainId === chain.id && row.from.toLowerCase() === walletRows[0]?.address.toLowerCase());
  if (!records.length) return '';
  return `<div class="disperse-history"><h3>Recent sends</h3>${records.slice(0, 8).map(row => {
    const link = row.hash && chain.explorerUrl ? `${chain.explorerUrl.replace(/\/$/, '')}/tx/${encodeURIComponent(row.hash)}` : '';
    return `<p><span class="history-status">${escapeHtml(row.status)}</span>${row.hash ? `<code>${escapeHtml(row.hash.slice(0, 12))}…</code>${link ? `<a href="${escapeHtml(link)}" target="_blank" rel="noreferrer">Explorer ↗</a>` : ''}` : '<span>Transaction status unknown; check the master wallet nonce before retry.</span>'}</p>`;
  }).join('')}</div>`;
}

function renderRetrievePreview(chain: ChainConfig): string {
  if (!retrievePreview) return '';
  const rows = retrievePreview;
  const eligible = rows.filter(row => !row.skippedReason && row.amount > 0n);
  const total = eligible.reduce((sum, row) => sum + row.amount, 0n);
  const fees = eligible.reduce((sum, row) => sum + row.estimatedFee, 0n);
  const buffers = eligible.reduce((sum, row) => sum + row.buffer, 0n);
  const skipped = rows.filter(row => row.skippedReason || row.amount === 0n);
  const skipList = skipped.length ? `<div class="sweep-skipped"><strong>Skipped (${skipped.length})</strong>${skipped.map(row => `<p>Wallet ${row.index} · ${escapeHtml(row.skippedReason ?? 'Balance is too low to cover fees and buffer.')}</p>`).join('')}</div>` : '';
  const confirm = eligible.length ? `<div class="confirm-box"><p>Type <strong>SWEEP</strong> to confirm transfers from ${eligible.length} wallet(s) to the master wallet.</p><input id="retrieve-confirm-text" autocomplete="off" aria-label="Type SWEEP to confirm" placeholder="Type SWEEP"><button class="button primary" id="confirm-retrieve">Confirm retrieve</button></div>` : '';
  return `<div class="disperse-preview"><h3>Retrieve preview</h3><dl><div><dt>Chain</dt><dd>${escapeHtml(chain.name)} (${chain.id})</dd></div><div><dt>Wallets to sweep</dt><dd>${eligible.length}</dd></div><div><dt>Total to master</dt><dd>${escapeHtml(formatEther(total))} ${escapeHtml(chain.symbol)}</dd></div><div><dt>Estimated fees</dt><dd>${escapeHtml(formatEther(fees))} ${escapeHtml(chain.symbol)}</dd></div><div><dt>Fee buffer held back</dt><dd>${escapeHtml(formatEther(buffers))} ${escapeHtml(chain.symbol)}</dd></div><div><dt>Skipped</dt><dd>${skipped.length}</dd></div></dl><p class="microcopy">Each wallet's transfer equals its current balance minus estimated fee and buffer. RPC work is limited to 3 wallets at a time.</p>${skipList}${confirm}</div>`;
}

function renderRetrieveHistory(chain: ChainConfig): string {
  const records = readHistory(localStorage).filter(row => row.chainId === chain.id && row.kind === 'retrieve');
  if (!records.length && !retrieveResults.length) return '';
  const persisted = records.slice(0, 12).map(row => {
    const link = row.hash && chain.explorerUrl ? `${chain.explorerUrl.replace(/\/$/, '')}/tx/${encodeURIComponent(row.hash)}` : '';
    return `<p><span class="history-status">${escapeHtml(row.status)}</span><code>${escapeHtml(row.from.slice(0, 10))}…</code>${row.hash ? `<code>${escapeHtml(row.hash.slice(0, 12))}…</code>${link ? `<a href="${escapeHtml(link)}" target="_blank" rel="noreferrer">Explorer ↗</a>` : ''}` : ''}</p>`;
  }).join('');
  const current = retrieveResults.map(row => `<p><span class="history-status">${escapeHtml(row.status)}</span>Wallet ${row.index}: ${escapeHtml(row.message ?? '')}${row.hash ? ` <code>${escapeHtml(row.hash.slice(0, 12))}…</code>` : ''}</p>`).join('');
  return `<div class="disperse-history"><h3>Retrieve status</h3>${current}${persisted}</div>`;
}

async function prepareRetrieve(): Promise<void> {
  if (retrieveBusy || mode !== 'dashboard') return;
  const chain = activeChain();
  const start = retrieveAll ? 1 : Number(app!.querySelector<HTMLInputElement>('#retrieve-start')?.value);
  const end = retrieveAll ? subwalletCount : Number(app!.querySelector<HTMLInputElement>('#retrieve-end')?.value);
  let selected: WalletAddress[];
  try { selected = selectRange(walletRows.slice(1), start, end); }
  catch (error) { return setStatus(messageFor(error), 'error'); }
  retrieveBusy = true; retrievePreview = null; render();
  const client = createReadClient(chain.rpcUrl);
  const master = walletRows[0]!.address;
  let rows: RetrieveRow[] = [];
  try {
    if (await getRpcChainId(chain.rpcUrl) !== chain.id) throw new Error('The selected RPC reports a different chain ID. Retrieve is blocked.');
    const settled = await mapWithConcurrency(selected, 3, async wallet => {
      await reconcileHistory(client, chain.id, wallet.address);
      if (hasUnresolvedSend(readHistory(localStorage), chain.id, wallet.address, [master])) {
        return { index: wallet.index, address: wallet.address, balance: 0n, estimatedFee: 0n, buffer: 0n, amount: 0n, skippedReason: 'A previous retrieve is pending or uncertain.' } satisfies RetrieveRow;
      }
      const balance = await client.getBalance({ address: wallet.address });
      if (balance === 0n) return { index: wallet.index, address: wallet.address, balance, estimatedFee: 0n, buffer: 0n, amount: 0n, skippedReason: 'Wallet has no ETH.' } satisfies RetrieveRow;
      const fee = await estimateTransactionFee(client, chain.id, wallet.address, master, '0x', balance, 0n);
      const plan = planSweep(balance, fee.totalFee, 25);
      return { index: wallet.index, address: wallet.address, ...plan, gas: fee.gas, maxFeePerGas: fee.maxFeePerGas, priorityFee: fee.priorityFee, ...(plan.skipped ? { skippedReason: 'Balance is too low to cover estimated fees and the 25% buffer.' } : {}) } satisfies RetrieveRow;
    });
    rows = settled.map((result, index) => result.status === 'fulfilled' ? result.value : ({ index: selected[index]!.index, address: selected[index]!.address, balance: 0n, estimatedFee: 0n, buffer: 0n, amount: 0n, skippedReason: messageFor(result.reason) }));
    retrievePreview = rows;
    retrievePreviewContext = { chainId: chain.id, rpcUrl: chain.rpcUrl };
    setStatus(`Retrieve preview ready: ${rows.filter(row => !row.skippedReason && row.amount > 0n).length} eligible, ${rows.filter(row => row.skippedReason).length} skipped.`);
  } catch (error) { retrievePreview = null; retrievePreviewContext = null; setStatus(messageFor(error), 'error'); }
  finally { retrieveBusy = false; render(); }
}

async function confirmRetrieve(): Promise<void> {
  if (!retrievePreview || retrieveBusy || app!.querySelector<HTMLInputElement>('#retrieve-confirm-text')?.value.trim() !== 'SWEEP') return setStatus('Type SWEEP exactly to confirm the retrieve.', 'error');
  const selected = retrievePreview.filter(row => !row.skippedReason && row.amount > 0n);
  if (!selected.length) return setStatus('No wallets have enough ETH to retrieve.', 'error');
  const chain = activeChain();
  if (!retrievePreviewContext || retrievePreviewContext.chainId !== chain.id || retrievePreviewContext.rpcUrl !== chain.rpcUrl) return setStatus('Network or RPC changed. Prepare a fresh retrieve preview.', 'error');
  const client = createReadClient(chain.rpcUrl);
  const master = walletRows[0]!.address;
  let phrase = '';
  try { phrase = phraseFromMemory(); }
  catch { return setStatus('Wallet is locked. Unlock and prepare a new retrieve preview.', 'error'); }
  retrieveBusy = true; render();
  try {
    assertRpcChainId(chain.id, await getRpcChainId(chain.rpcUrl));
    const results = await mapWithConcurrency(selected, 3, async row => {
      const record: DisperseRecord = { id: `retrieve-${chain.id}-${Date.now()}-${row.index}-${crypto.randomUUID()}`, kind: 'retrieve', chainId: chain.id, from: row.address, recipients: [master.toLowerCase()], status: 'preparing', createdAt: Date.now() };
      let sendStarted = false;
      let recordWritten = false;
      try {
        await reconcileHistory(client, chain.id, row.address);
        if (hasUnresolvedSend(readHistory(localStorage), chain.id, row.address, [master])) throw new Error('An earlier retrieve is still pending or uncertain.');
        writeRecord(localStorage, record);
        recordWritten = true;
        const balance = await client.getBalance({ address: row.address });
        if (balance < row.amount + row.estimatedFee) throw new Error('Balance changed and no longer covers the previewed transfer and fee.');
        await client.call({ account: row.address, to: master, value: row.amount });
        const nonce = await client.getTransactionCount({ address: row.address, blockTag: 'pending' });
        const signer = createLocalSigner(phrase, chain.id, chain.rpcUrl, row.index);
        if (signer.address.toLowerCase() !== row.address.toLowerCase()) throw new Error('Derived sub-wallet address did not match the preview.');
        if (row.gas === undefined || row.maxFeePerGas === undefined || row.priorityFee === undefined) throw new Error('Missing transaction fee estimate.');
        writeRecord(localStorage, { ...record, nonce, status: 'unknown' });
        sendStarted = true;
        const hash = await sendPreparedTransaction(signer, { to: master, data: '0x', value: row.amount, gas: row.gas, maxFeePerGas: row.maxFeePerGas, maxPriorityFeePerGas: row.priorityFee, nonce });
        writeRecord(localStorage, { ...record, nonce, hash, status: 'pending' });
        return { index: row.index, address: row.address, status: 'pending', hash };
      } catch (error) {
        if (recordWritten) writeRecord(localStorage, { ...record, status: sendStarted ? 'unknown' : 'failed' });
        return { index: row.index, address: row.address, status: sendStarted ? 'unknown' : 'failed', message: messageFor(error) };
      }
    });
    retrieveResults = results.map(result => result.status === 'fulfilled' ? result.value : ({ index: 0, address: master, status: 'failed', message: messageFor(result.reason) }));
    const succeeded = retrieveResults.filter(row => row.status === 'pending').length;
    const failed = retrieveResults.length - succeeded;
    setStatus(`Retrieve complete: ${succeeded} submitted, ${failed} failed or uncertain.`, failed ? 'error' : 'info');
    retrievePreview = null;
    retrievePreviewContext = null;
  } catch (error) { setStatus(messageFor(error), 'error'); }
  finally { phrase = ''; retrieveBusy = false; render(); }
}

async function prepareDisperse(): Promise<void> {
  if (disperseBusy || mode !== 'dashboard') return;
  const chain = activeChain();
  const start = Number(app!.querySelector<HTMLInputElement>('#disperse-start')?.value);
  const end = Number(app!.querySelector<HTMLInputElement>('#disperse-end')?.value);
  const topUp = app!.querySelector<HTMLInputElement>('#disperse-topup')?.checked ?? false;
  try {
    if (!isSupportedMulticallChain(chain.id)) throw new Error('The official Multicall3 deployment and fee model are not verified for this chain. Sending is blocked.');
    if (await getRpcChainId(chain.rpcUrl) !== chain.id) throw new Error('The selected RPC reports a different chain ID. Sending is blocked.');
    const code = await createReadClient(chain.rpcUrl).getBytecode({ address: MULTICALL3_ADDRESS });
    if (!code || code === '0x') throw new Error('Multicall3 bytecode is missing on this chain. Sending is blocked.');
    if (!isVerifiedMulticallCode(code)) throw new Error('Multicall3 runtime code does not match the verified Sepolia deployment. Sending is blocked.');
    const deployedChainId = await createReadClient(chain.rpcUrl).readContract({ address: MULTICALL3_ADDRESS, abi: multicallIdentityAbi, functionName: 'getChainId' });
    if (Number(deployedChainId) !== chain.id) throw new Error('The contract at the canonical Multicall3 address reports a different chain ID. Sending is blocked.');
    const selected = selectRange(walletRows.slice(1), start, end);
    const client = createReadClient(chain.rpcUrl);
    await reconcileHistory(client, chain.id, walletRows[0]!.address);
    if (hasUnresolvedSend(readHistory(localStorage), chain.id, walletRows[0]!.address, selected.map(row => row.address))) throw new Error('A previous send to one or more selected wallets is still pending or uncertain. Check its explorer status before retrying.');
    const rawAmount = app!.querySelector<HTMLInputElement>('#disperse-amount')?.value.trim() ?? '';
    const amount = parseEther(rawAmount);
    const amounts = calculateAmounts(await Promise.all(selected.map(row => client.getBalance({ address: row.address }))), amount, topUp);
    const transfers = selected.map((row, index) => ({ address: row.address, value: amounts[index]! })).filter(item => item.value > 0n);
    if (!transfers.length) throw new Error('All selected wallets already meet the target balance.');
    const maxTotal = parseEther(app!.querySelector<HTMLInputElement>('#disperse-max-total')?.value.trim() ?? '');
    const maxFee = parseEther(app!.querySelector<HTMLInputElement>('#disperse-max-fee')?.value.trim() ?? '');
    const latest = await client.getBlock();
    const maxGas = (latest.gasLimit * 7n) / 10n;
    const batches = await splitBatches(transfers, async items => {
      const encoded = encodeBatch(items);
      await client.call({ account: walletRows[0]!.address, to: MULTICALL3_ADDRESS, data: encoded.data, value: encoded.value });
      return (await estimateBatchFee(client, chain.id, walletRows[0]!.address, encoded)).gas;
    }, maxGas);
    const encoded = batches.map(encodeBatch);
    const feeRows = await Promise.all(encoded.map(batch => estimateBatchFee(client, chain.id, walletRows[0]!.address, batch)));
    const total = transfers.reduce((sum, row) => sum + row.value, 0n);
    const fees = feeRows.reduce((sum, row) => sum + row.totalFee, 0n);
    enforceLimits(total, fees, maxTotal, maxFee);
    const masterBalance = await client.getBalance({ address: walletRows[0]!.address });
    if (masterBalance < total + fees) throw new Error('Master balance is too low for the transfer amount plus estimated fees.');
    dispersePreview = { chainId: chain.id, rpcUrl: chain.rpcUrl, transfers, batches: encoded, total, fees, masterAfter: masterBalance - total - fees, feesByBatch: feeRows };
    setStatus(`Preview ready. ${transfers.length} wallet(s) across ${encoded.length} batch(es) passed simulation.`);
  } catch (error) { dispersePreview = null; setStatus(messageFor(error), 'error'); }
  render();
}

async function reconcileHistory(client: ReturnType<typeof createReadClient>, chainId: number, from: string): Promise<void> {
  for (const row of readHistory(localStorage).filter(item => item.chainId === chainId && item.from.toLowerCase() === from.toLowerCase() && item.status === 'pending' && item.hash)) {
    try {
      const receipt = await client.getTransactionReceipt({ hash: row.hash as `0x${string}` });
      writeRecord(localStorage, { ...row, status: receipt.status === 'success' ? 'confirmed' : 'failed' });
    } catch { /* Still pending, or the RPC cannot yet find it. Keep the retry lock. */ }
  }
}

async function confirmDisperse(): Promise<void> {
  if (!dispersePreview || disperseBusy || app!.querySelector<HTMLInputElement>('#disperse-confirm-text')?.value.trim() !== 'SEND') return setStatus('Type SEND exactly to confirm the transfer.', 'error');
  const chain = activeChain();
  const preview = dispersePreview;
  if (preview.chainId !== chain.id || preview.rpcUrl !== chain.rpcUrl) return setStatus('Network or RPC changed. Prepare a fresh disperse preview.', 'error');
  const client = createReadClient(chain.rpcUrl);
  const from = walletRows[0]!.address;
  if (hasUnresolvedSend(readHistory(localStorage), chain.id, from, preview.transfers.map(row => row.address))) return setStatus('A matching send is already pending or uncertain.', 'error');
  if (!storageGet(VAULT_STORAGE_KEY)) return setStatus('Wallet is locked. Unlock and prepare a new preview.', 'error');
  disperseBusy = true; render();
  let phrase = '';
  try { phrase = phraseFromMemory(); }
  catch { disperseBusy = false; render(); return setStatus('Wallet is locked. Unlock and prepare a new preview.', 'error'); }
  try {
    assertRpcChainId(chain.id, await getRpcChainId(chain.rpcUrl));
    const code = await client.getBytecode({ address: MULTICALL3_ADDRESS });
    if (!isVerifiedMulticallCode(code)) throw new Error('Multicall3 runtime code check failed. Sending is blocked.');
    const deployedChainId = await client.readContract({ address: MULTICALL3_ADDRESS, abi: multicallIdentityAbi, functionName: 'getChainId' });
    assertRpcChainId(chain.id, Number(deployedChainId));
    const signer = createLocalSigner(phrase, chain.id, chain.rpcUrl);
    if (signer.address.toLowerCase() !== from.toLowerCase()) throw new Error('Derived master address does not match the displayed master wallet.');
    for (let index = 0; index < preview.batches.length; index++) {
      const batch = preview.batches[index]!;
      const fee = preview.feesByBatch[index]!;
      const id = `${chain.id}-${Date.now()}-${index}-${crypto.randomUUID()}`;
      const record: DisperseRecord = { id, chainId: chain.id, from, status: 'preparing', recipients: batch.transfers.map(row => row.address.toLowerCase()), createdAt: Date.now() };
      writeRecord(localStorage, record);
      try {
        await client.call({ account: from, to: MULTICALL3_ADDRESS, data: batch.data, value: batch.value });
        const nonce = await client.getTransactionCount({ address: from, blockTag: 'pending' });
        const hash = await sendPreparedTransaction(signer, { to: MULTICALL3_ADDRESS, data: batch.data, value: batch.value, gas: fee.gas, maxFeePerGas: fee.maxFeePerGas, maxPriorityFeePerGas: fee.priorityFee, nonce });
        writeRecord(localStorage, { ...record, hash, nonce, status: 'pending' });
        setStatus(`Batch ${index + 1}/${preview.batches.length} submitted: ${hash}`);
        render();
      } catch (error) {
        writeRecord(localStorage, { ...record, status: 'unknown' });
        throw new Error(`Batch ${index + 1} failed or its submission status is uncertain. Later batches were stopped. ${messageFor(error)}`);
      }
    }
    dispersePreview = null;
    retrievePreview = null; retrievePreviewContext = null;
    setStatus('All batches were submitted. Pending transaction hashes are saved on this device.');
  } catch (error) { setStatus(messageFor(error), 'error'); }
  finally { phrase = ''; disperseBusy = false; render(); }
}

function isRateLimited(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth++) {
    if (typeof current === 'object' && current !== null) {
      const candidate = current as { status?: unknown; statusCode?: unknown; message?: unknown; cause?: unknown };
      if (candidate.status === 429 || candidate.statusCode === 429) return true;
      if (typeof candidate.message === 'string' && /429|rate.?limit|too many requests/i.test(candidate.message)) return true;
      current = candidate.cause;
    } else if (typeof current === 'string') return /429|rate.?limit|too many requests/i.test(current);
    else break;
  }
  return false;
}
function pause(ms: number): Promise<void> { return new Promise(resolve => window.setTimeout(resolve, ms)); }

async function readBalanceWithRetry(client: ReturnType<typeof createReadClient>, address: Address): Promise<BalanceRow> {
  for (let attempt = 0; attempt < 4; attempt++) {
    try { return { value: await client.getBalance({ address }) }; }
    catch (error) {
      const limited = isRateLimited(error);
      if (isRpcTimeoutError(error)) return { error: 'timeout' };
      if (!limited) return { error: 'rpc' };
      if (attempt === 3) return { error: 'rate-limit' };
      await pause(500 * 2 ** attempt);
    }
  }
  return { error: 'rate-limit' };
}

async function loadBalances(): Promise<void> {
  if (mode !== 'dashboard' || busy) return;
  const currentRequest = ++balanceRequest;
  const chain = activeChain();
  const addresses = [...walletRows];
  balances = new Map(addresses.map(row => [`${chain.id}:${row.address.toLowerCase()}`, { loading: true }]));
  render();
  const client = createReadClient(chain.rpcUrl);
  for (let offset = 0; offset < addresses.length; offset += 5) {
    const batch = addresses.slice(offset, offset + 5);
    const results = await Promise.all(batch.map(row => readBalanceWithRetry(client, row.address)));
    if (currentRequest !== balanceRequest || mode !== 'dashboard' || activeChain().id !== chain.id) return;
    batch.forEach((row, index) => balances.set(`${chain.id}:${row.address.toLowerCase()}`, results[index]!));
    render();
  }
  if ([...balances.values()].some(row => row.error === 'timeout')) setStatus('RPC timed out, try again.', 'error');
  else if ([...balances.values()].some(row => row.error === 'rate-limit')) setStatus('RPC rate limit reached. Some balances need another refresh or a different RPC.', 'error');
  else if ([...balances.values()].some(row => row.error === 'rpc')) setStatus('Some balances could not be read from this RPC. Try again or use another endpoint.', 'error');
  else setStatus(`Balances refreshed on ${chain.name}.`);
}

function validHttpsUrl(value: string, field: string, optional = false): string {
  const input = value.trim();
  if (!input && optional) return '';
  let parsed: URL;
  try { parsed = new URL(input); } catch { throw new Error(`${field} must be a valid HTTPS URL.`); }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new Error(`${field} must use HTTPS and must not include URL-embedded credentials.`);
  return parsed.toString();
}

async function savePresetRpc(): Promise<void> {
  const chain = activeChain();
  if (!chain.preset) return setStatus('Select a preset chain before changing its RPC.', 'error');
  let rpcUrl: string;
  try { rpcUrl = validHttpsUrl(app!.querySelector<HTMLInputElement>('#preset-rpc-url')?.value ?? '', 'RPC URL'); }
  catch (error) { return setStatus(messageFor(error), 'error'); }
  busy = true; setStatus('Checking RPC chain ID…'); render();
  try {
    const actualChainId = await getRpcChainId(rpcUrl);
    assertRpcChainId(chain.id, actualChainId);
    const updated = { ...presetRpcOverrides, [chain.id]: rpcUrl };
    localStorage.setItem(PRESET_RPC_OVERRIDES_KEY, JSON.stringify(updated));
    presetRpcOverrides = updated;
    dispersePreview = null; retrievePreview = null; retrievePreviewContext = null;
    balances.clear();
    statusText = `Saved and verified the RPC for ${chain.name} on this device.`;
    statusKind = 'info';
  } catch (error) {
    statusText = messageFor(error);
    statusKind = 'error';
  } finally { busy = false; }
  render();
  if (activeChain().id === chain.id && presetRpcOverrides[chain.id] === rpcUrl) void loadBalances();
}

async function addChain(): Promise<void> {
  const name = app!.querySelector<HTMLInputElement>('#new-chain-name')?.value.trim() ?? '';
  const rpcInput = app!.querySelector<HTMLInputElement>('#new-chain-rpc')?.value ?? '';
  const chainId = Number(app!.querySelector<HTMLInputElement>('#new-chain-id')?.value);
  const symbol = app!.querySelector<HTMLInputElement>('#new-chain-symbol')?.value.trim().toUpperCase() ?? '';
  const explorerInput = app!.querySelector<HTMLInputElement>('#new-chain-explorer')?.value ?? '';
  if (!name || !symbol || !Number.isSafeInteger(chainId) || chainId <= 0) return setStatus('Enter a name, symbol, and positive integer chain ID.', 'error');
  let rpcUrl: string;
  let explorerUrl: string;
  try { rpcUrl = validHttpsUrl(rpcInput, 'RPC URL'); explorerUrl = validHttpsUrl(explorerInput, 'Explorer URL', true); }
  catch (error) { return setStatus(messageFor(error), 'error'); }
  if (chainList().some(chain => chain.id === chainId)) return setStatus('A chain with this ID is already in the list.', 'error');
  busy = true; setStatus('Checking the RPC chain ID…'); render();
  try {
    const actualChainId = await getRpcChainId(rpcUrl);
    assertRpcChainId(chainId, actualChainId);
    customChains = [...customChains, { id: chainId, name, rpcUrl, symbol, explorerUrl }];
    localStorage.setItem(CHAINS_KEY, JSON.stringify(customChains));
    selectedChainId = chainId;
    localStorage.setItem('fieldkey.selected-chain.v1', String(chainId));
    balances.clear();
    showAddChain = false;
    statusText = `Added ${name} after its RPC confirmed chain ID ${chainId}.`;
    statusKind = 'info';
  } catch (error) {
    statusText = isRpcTimeoutError(error) ? 'RPC timed out, try again.' : isRateLimited(error) ? 'The RPC rate-limited its chain ID check. Wait and try again.' : (error instanceof Error && error.message.startsWith('RPC reports chain ID') ? error.message : 'Could not verify that RPC. Check its HTTPS URL and CORS support.');
    statusKind = 'error';
  } finally { busy = false; }
  render();
  if (selectedChainId === chainId && chainList().some(chain => chain.id === chainId)) void loadBalances();
}

function bindGlobalSafetyHandlers(): void {
  const activity = () => { if (mode === 'dashboard') armIdleTimer(); };
  window.addEventListener('pointerdown', activity, { passive: true });
  window.addEventListener('keydown', activity);
  window.addEventListener('touchstart', activity, { passive: true });
  document.addEventListener('visibilitychange', () => { if (document.hidden && mode === 'dashboard') lockWallet(); });
  window.addEventListener('pagehide', () => {
    if (mode === 'dashboard') {
      wipePhraseBytes();
      mode = 'unlock';
    }
  });
  window.addEventListener('beforeunload', wipePhraseBytes);
}

bindGlobalSafetyHandlers();
render();




