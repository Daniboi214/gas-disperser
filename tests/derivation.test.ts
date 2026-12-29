import { describe, expect, it } from 'vitest';
import { deriveWalletAddresses, isValidMnemonic } from '../src/wallet/derivation';

const testMnemonic = 'test test test test test test test test test test test junk';

describe('BIP-44 Ethereum address derivation', () => {
  it('derives the master at index 0 and sub-wallets at indices 1..N', () => {
    const wallets = deriveWalletAddresses(testMnemonic, 2);
    expect(wallets).toHaveLength(3);
    expect(wallets.map(wallet => wallet.index)).toEqual([0, 1, 2]);
    expect(wallets[0]?.address).toBe('0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266');
    expect(wallets[1]?.address).toBe('0x70997970C51812dc3A010C7d01b50e0d17dc79C8');
    expect(new Set(wallets.map(wallet => wallet.address)).size).toBe(3);
  });

  it('rejects invalid phrases and counts outside the supported range', () => {
    expect(isValidMnemonic(testMnemonic)).toBe(true);
    expect(isValidMnemonic('not a real phrase')).toBe(false);
    expect(() => deriveWalletAddresses(testMnemonic, 201)).toThrow();
    expect(() => deriveWalletAddresses(testMnemonic, -1)).toThrow();
  });
});
