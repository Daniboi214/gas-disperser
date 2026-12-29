import { encodeFunctionData, keccak256, type Address, type Hex } from 'viem';

export const MULTICALL3_ADDRESS = '0xcA11bde05977b3631167028862bE2a173976CA11' as const;
export const multicallIdentityAbi = [{ type: 'function', name: 'getChainId', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] }] as const;
export const VERIFIED_MULTICALL_RUNTIME_HASH = '0xd5c15df687b16f2ff992fc8d767b4216323184a2bbc6ee2f9c398c318e770891';
const verifiedChainIds = new Set([1, 11155111, 57073, 763373, 4663, 46630]);
export function isVerifiedMulticallCode(code: Hex | undefined, expectedHash: Hex = VERIFIED_MULTICALL_RUNTIME_HASH): boolean { return Boolean(code && code !== '0x' && keccak256(code) === expectedHash); }
export function isSupportedMulticallChain(chainId: number): boolean { return verifiedChainIds.has(chainId); }
const aggregate3ValueAbi = [{
  type: 'function', name: 'aggregate3Value', stateMutability: 'payable',
  inputs: [{ name: 'calls', type: 'tuple[]', components: [
    { name: 'target', type: 'address' }, { name: 'allowFailure', type: 'bool' },
    { name: 'value', type: 'uint256' }, { name: 'callData', type: 'bytes' },
  ] }],
  outputs: [{ name: 'returnData', type: 'tuple[]', components: [{ name: 'success', type: 'bool' }, { name: 'returnData', type: 'bytes' }] }],
}] as const;

export type Transfer = { address: Address; value: bigint };
export type PreparedBatch = { transfers: Transfer[]; value: bigint; data: Hex };

export function calculateAmounts(balances: readonly bigint[], amount: bigint, topUp: boolean): bigint[] {
  if (amount <= 0n) throw new Error('Amount must be greater than zero.');
  return balances.map(balance => topUp ? (balance >= amount ? 0n : amount - balance) : amount);
}

export function selectRange<T>(items: readonly T[], startIndex: number, endIndex: number): T[] {
  if (!Number.isInteger(startIndex) || !Number.isInteger(endIndex) || startIndex < 1 || endIndex < startIndex) throw new Error('Choose a valid sub-wallet range.');
  const selected = items.filter((_, position) => position + 1 >= startIndex && position + 1 <= endIndex);
  if (selected.length !== endIndex - startIndex + 1) throw new Error('The selected range exceeds the available sub-wallets.');
  return selected;
}

export function encodeBatch(transfers: readonly Transfer[]): PreparedBatch {
  if (!transfers.length) throw new Error('A batch must contain at least one transfer.');
  const value = transfers.reduce((sum, item) => sum + item.value, 0n);
  const data = encodeFunctionData({ abi: aggregate3ValueAbi, functionName: 'aggregate3Value', args: [transfers.map(item => ({ target: item.address, allowFailure: false, value: item.value, callData: '0x' as const }))] });
  return { transfers: [...transfers], value, data };
}

export async function splitBatches<T>(items: readonly T[], measure: (batch: readonly T[]) => Promise<bigint>, maxGas: bigint, maxItems = 50): Promise<T[][]> {
  if (maxGas <= 0n || maxItems < 1) throw new Error('Invalid batch limits.');
  const batches: T[][] = [];
  async function add(candidate: T[]): Promise<void> {
    if (!candidate.length) return;
    if (candidate.length > maxItems) {
      const mid = Math.floor(candidate.length / 2); await add(candidate.slice(0, mid)); await add(candidate.slice(mid)); return;
    }
    try {
      const gas = await measure(candidate);
      if (gas > maxGas) throw new Error('BATCH_GAS_LIMIT');
      batches.push(candidate);
    } catch (error) {
      if (candidate.length === 1) throw error;
      const mid = Math.floor(candidate.length / 2); await add(candidate.slice(0, mid)); await add(candidate.slice(mid));
    }
  }
  for (let offset = 0; offset < items.length; offset += maxItems) await add(items.slice(offset, offset + maxItems));
  return batches;
}

export function enforceLimits(total: bigint, estimatedFee: bigint, maxTotal: bigint, maxFee: bigint): void {
  if (total <= 0n) throw new Error('There are no transfers to send.');
  if (total > maxTotal) throw new Error('Total transfer amount exceeds the configured maximum.');
  if (estimatedFee > maxFee) throw new Error('Estimated fees exceed the configured maximum.');
}

