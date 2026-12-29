import { encodeFunctionData, parseAbi, serializeTransaction, type Address, type Hex, type PublicClient } from 'viem';
import { MULTICALL3_ADDRESS, type PreparedBatch } from './disperse';

const gasOracle = '0x420000000000000000000000000000000000000F' as const;
const oracleAbi = parseAbi(['function getL1Fee(bytes data) view returns (uint256)']);
const ARBITRUM_CHAIN_IDS = new Set([4663, 46630]);

export function estimatedTotalFee(chainId: number, gasCostAtFeeCap: bigint, separateL1Fee: bigint): { totalFee: bigint; l1IncludedInGasEstimate: boolean } {
  const l1IncludedInGasEstimate = ARBITRUM_CHAIN_IDS.has(chainId);
  return { totalFee: gasCostAtFeeCap + (l1IncludedInGasEstimate ? 0n : separateL1Fee), l1IncludedInGasEstimate };
}

/** Arbitrum eth_estimateGas includes parent-chain data cost; OP Stack adds its oracle quote separately. */
export async function estimateTransactionFee(client: PublicClient, chainId: number, from: Address, to: Address, txData: Hex, value: bigint, gasEstimateValue = value): Promise<{ gas: bigint; maxFeePerGas: bigint; priorityFee: bigint; l1Fee: bigint; l1IncludedInGasEstimate: boolean; totalFee: bigint }> {
  const estimate = await client.estimateGas({ account: from, to, data: txData, value: gasEstimateValue });
  const gas = estimate + estimate / 5n;
  const [block, priority] = await Promise.all([client.getBlock(), client.estimateMaxPriorityFeePerGas().catch(() => 1_000_000_000n)]);
  const baseFee = block.baseFeePerGas ?? await client.getGasPrice();
  const maxFeePerGas = baseFee * 2n + priority;
  let l1Fee = 0n;
  if (chainId === 57073 || chainId === 763373) {
    // A dummy signature has the same RLP shape as the final signed envelope. Add 25% headroom for signature byte variation.
    const signature = { r: ('0x' + 'ff'.repeat(32)) as Hex, s: ('0x' + 'ff'.repeat(32)) as Hex, yParity: 0 as const };
    const unsignedEnvelope = serializeTransaction({ chainId, nonce: 0, gas, maxFeePerGas, maxPriorityFeePerGas: priority, to, value, data: txData }, signature);
    const oracleCallData = encodeFunctionData({ abi: oracleAbi, functionName: 'getL1Fee', args: [unsignedEnvelope] });
    l1Fee = await client.call({ to: gasOracle, data: oracleCallData }).then(result => BigInt(result.data ?? '0x0'));
    l1Fee = l1Fee * 5n / 4n + 1n;
  } else if (!ARBITRUM_CHAIN_IDS.has(chainId) && chainId !== 1 && chainId !== 11155111) {
    throw new Error('Fee estimation is not supported for this chain. Sending is blocked.');
  }
  const fee = estimatedTotalFee(chainId, gas * maxFeePerGas, l1Fee);
  return { gas, maxFeePerGas, priorityFee: priority, l1Fee, ...fee };
}

export function estimateBatchFee(client: PublicClient, chainId: number, from: Address, batch: PreparedBatch) {
  return estimateTransactionFee(client, chainId, from, MULTICALL3_ADDRESS, batch.data, batch.value);
}
