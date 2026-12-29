import { createPublicClient, http, type Address } from 'viem';

export function createReadClient(rpcUrl: string) {
  return createPublicClient({ transport: http(rpcUrl, { timeout: 12_000, retryCount: 0 }) });
}

export async function getRpcChainId(rpcUrl: string): Promise<number> {
  return createReadClient(rpcUrl).getChainId();
}

export async function getNativeBalance(rpcUrl: string, address: Address): Promise<bigint> {
  return createReadClient(rpcUrl).getBalance({ address });
}
