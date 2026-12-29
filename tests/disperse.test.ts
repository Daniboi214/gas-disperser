import { describe, expect, it } from 'vitest';
import { calculateAmounts, enforceLimits, selectRange, splitBatches } from '../src/operations/disperse';
import { hasUnresolvedSend, HISTORY_KEY, readHistory, writeRecord } from '../src/operations/history';

describe('disperse amounts and limits', () => {
  it('calculates fixed and target top-up amounts without negative transfers', () => {
    expect(calculateAmounts([0n, 4n, 12n], 10n, false)).toEqual([10n, 10n, 10n]);
    expect(calculateAmounts([0n, 4n, 12n], 10n, true)).toEqual([10n, 6n, 0n]);
  });
  it('selects one-based sub-wallet ranges and rejects invalid ranges', () => {
    expect(selectRange(['a', 'b', 'c'], 2, 3)).toEqual(['b', 'c']);
    expect(() => selectRange(['a'], 1, 2)).toThrow();
  });
  it('enforces spend and fee limits', () => {
    expect(() => enforceLimits(8n, 2n, 10n, 3n)).not.toThrow();
    expect(() => enforceLimits(11n, 2n, 10n, 3n)).toThrow(/Total transfer/);
    expect(() => enforceLimits(8n, 4n, 10n, 3n)).toThrow(/fees/);
  });
});

describe('batching and retry protection', () => {
  it('splits batches when a gas estimate exceeds the limit', async () => {
    const batches = await splitBatches([1, 2, 3, 4, 5], async batch => BigInt(batch.length * 10), 20n, 10);
    expect(batches.flat()).toEqual([1, 2, 3, 4, 5]);
    expect(batches.every(batch => batch.length <= 2)).toBe(true);
  });
  it('stops on a singleton batch simulation failure', async () => {
    await expect(splitBatches([1, 2, 3], async batch => { if (batch.includes(2)) throw new Error('revert'); return 1n; }, 10n)).rejects.toThrow('revert');
  });
  it('persists pending hashes and blocks an overlapping retry', () => {
    const map = new Map<string, string>();
    const storage = { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => { map.set(key, value); } };
    writeRecord(storage, { id: 'a', chainId: 11155111, from: '0xabc', hash: '0x123', status: 'pending', recipients: ['0xdef'], createdAt: 1 });
    const records = readHistory(storage);
    expect(map.has(HISTORY_KEY)).toBe(true);
    expect(hasUnresolvedSend(records, 11155111, '0xAbC', ['0xDeF'])).toBe(true);
    expect(hasUnresolvedSend(records, 11155111, '0xabc', ['0x999'])).toBe(false);
  });
});
