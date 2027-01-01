import { createPublicClient, http, type Address } from 'viem';

export const READ_RPC_TIMEOUT_MS = 20_000;
export const READ_RPC_RETRY_COUNT = 2;
export const READ_RPC_RETRY_DELAY_MS = 750;

export function isRpcTimeoutError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current; depth++) {
    if (current instanceof Error) {
      const http = current as Error & { status?: number; statusCode?: number; cause?: unknown };
      if (http.name === 'TimeoutError' || http.name === 'AbortError' || http.status === 408 || http.statusCode === 408 || /(timed\s*out|time\s*out|timeout|aborted)/i.test(http.message)) return true;
      current = http.cause;
    } else if (typeof current === 'object' && current !== null) {
      const item = current as { name?: unknown; message?: unknown; status?: unknown; statusCode?: unknown; cause?: unknown };
      if (item.name === 'TimeoutError' || item.name === 'AbortError' || item.status === 408 || item.statusCode === 408 || (typeof item.message === 'string' && /(timed\s*out|time\s*out|timeout|aborted)/i.test(item.message))) return true;
      current = item.cause;
    } else if (typeof current === 'string') return /(timed\s*out|time\s*out|timeout|aborted)/i.test(current);
    else break;
  }
  return false;
}

export function createReadClient(rpcUrl: string, fetchFn?: typeof fetch) {
  return createPublicClient({ transport: http(rpcUrl, { timeout: READ_RPC_TIMEOUT_MS, retryCount: READ_RPC_RETRY_COUNT, retryDelay: READ_RPC_RETRY_DELAY_MS, fetchFn }) });
}

export function assertRpcChainId(expected: number, actual: number): void {
  if (actual !== expected) throw new Error(`RPC reports chain ID ${actual}, not ${expected}.`);
}

export async function getRpcChainId(rpcUrl: string): Promise<number> {
  return createReadClient(rpcUrl).getChainId();
}

export async function getNativeBalance(rpcUrl: string, address: Address): Promise<bigint> {
  return createReadClient(rpcUrl).getBalance({ address });
}
