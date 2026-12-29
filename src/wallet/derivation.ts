import { validateMnemonic } from '@scure/bip39';
import { english, mnemonicToAccount } from 'viem/accounts';
import type { Address } from 'viem';

export const MAX_SUBWALLETS = 200;
export interface WalletAddress { index: number; address: Address }

export function normalizeMnemonic(input: string): string {
  return input.normalize('NFKD').trim().replace(/\s+/g, ' ').toLowerCase();
}

export function isValidMnemonic(input: string): boolean {
  try { return validateMnemonic(normalizeMnemonic(input), english); }
  catch { return false; }
}

export function deriveWalletAddresses(input: string, subwalletCount: number): WalletAddress[] {
  const mnemonic = normalizeMnemonic(input);
  if (!isValidMnemonic(mnemonic)) throw new Error('Enter a valid English BIP-39 seed phrase.');
  if (!Number.isInteger(subwalletCount) || subwalletCount < 0 || subwalletCount > MAX_SUBWALLETS) {
    throw new Error(`Sub-wallet count must be between 0 and ${MAX_SUBWALLETS}.`);
  }
  const rows: WalletAddress[] = [];
  for (let index = 0; index <= subwalletCount; index++) {
    const account = mnemonicToAccount(mnemonic, { accountIndex: 0, addressIndex: index });
    rows.push({ index, address: account.address });
  }
  return rows;
}
