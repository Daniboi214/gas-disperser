export type DisperseRecord = { id: string; chainId: number; from: string; hash?: string; nonce?: number; kind?: 'disperse' | 'retrieve'; status: 'preparing' | 'pending' | 'confirmed' | 'failed' | 'unknown'; recipients: string[]; createdAt: number };
export const HISTORY_KEY = 'fieldkey.disperse-history.v1';

export function readHistory(storage: Pick<Storage, 'getItem'>): DisperseRecord[] {
  try {
    const value: unknown = JSON.parse(storage.getItem(HISTORY_KEY) ?? '[]');
    if (!Array.isArray(value)) return [];
    return value.filter((row): row is DisperseRecord => row && typeof row.id === 'string' && Number.isSafeInteger(row.chainId) && typeof row.from === 'string' && ['preparing', 'pending', 'confirmed', 'failed', 'unknown'].includes(row.status) && Array.isArray(row.recipients));
  } catch { return []; }
}
export function writeRecord(storage: Pick<Storage, 'setItem' | 'getItem'>, record: DisperseRecord): void {
  const current = readHistory(storage).filter(row => row.id !== record.id);
  storage.setItem(HISTORY_KEY, JSON.stringify([record, ...current].slice(0, 100)));
}
export function hasUnresolvedSend(records: readonly DisperseRecord[], chainId: number, from: string, recipients: readonly string[]): boolean {
  const wanted = new Set(recipients.map(item => item.toLowerCase()));
  return records.some(row => row.chainId === chainId && row.from.toLowerCase() === from.toLowerCase() && ['preparing', 'pending', 'unknown'].includes(row.status) && row.recipients.some(address => wanted.has(address.toLowerCase())));
}
