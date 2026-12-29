import { encodeFunctionData, parseAbi, serializeTransaction, type Address, type Hex, type PublicClient } from 'viem';
import { MULTICALL3_ADDRESS, type PreparedBatch } from './disperse';

const gasOracle = '0x420000000000000000000000000000000000000F' as const;
const oracleAbi = parseAbi(['function getL1Fee(bytes data) view returns (uint256)']);

/** Returns execution gas, fee cap and OP Stack L1 data fee using the official GasPriceOracle predeploy. */
export async function estimateBatchFee(client: PublicClient, chainId: number, from: Address, batch: PreparedBatch): Promise<{ gas: bigint; maxFeePerGas: bigint; priorityFee: bigint; l1Fee: bigint; totalFee: bigint }> {
  const estimate = await client.estimateGas({ account: from, to: MULTICALL3_ADDRESS, data: batch.data, value: batch.value });
  const gas = estimate + estimate / 5n;
  const [block, priority] = await Promise.all([client.getBlock(), client.estimateMaxPriorityFeePerGas().catch(() => 1_000_000_000n)]);
  const baseFee = block.baseFeePerGas ?? await client.getGasPrice();
  const maxFeePerGas = baseFee * 2n + priority;
  let l1Fee = 0n;
  if (chainId === 57073 || chainId === 763373) {
    // A dummy signature has the same RLP shape as the final signed envelope. Add 25% headroom for signature byte variation.
    const signature = { r: ('0x' + 'ff'.repeat(32)) as Hex, s: ('0x' + 'ff'.repeat(32)) as Hex, yParity: 0 as const };
    const unsignedEnvelope = serializeTransaction({ chainId, nonce: 0, gas, maxFeePerGas, maxPriorityFeePerGas: priority, to: MULTICALL3_ADDRESS, value: batch.value, data: batch.data }, signature);
    const data = encodeFunctionData({ abi: oracleAbi, functionName: 'getL1Fee', args: [unsignedEnvelope] });
    l1Fee = await client.call({ to: gasOracle, data }).then(result => BigInt(result.data ?? '0x0'));
    l1Fee = l1Fee * 5n / 4n + 1n;
  } else if (chainId !== 1 && chainId !== 11155111) {
    throw new Error('Fee estimation is not supported for this chain. Sending is blocked.');
  }
  const totalFee = gas * maxFeePerGas + l1Fee;
  return { gas, maxFeePerGas, priorityFee: priority, l1Fee, totalFee };
}
