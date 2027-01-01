import { describe, expect, it } from 'vitest';
import { assertRpcChainId, createReadClient, isRpcTimeoutError, READ_RPC_RETRY_COUNT, READ_RPC_RETRY_DELAY_MS, READ_RPC_TIMEOUT_MS } from '../src/chain/readOnly';

describe('read RPC reliability', () => {
  it('uses a 20 second timeout with exponential retries', () => {
    expect(READ_RPC_TIMEOUT_MS).toBe(20_000);
    expect(READ_RPC_RETRY_COUNT).toBe(2);
    expect(READ_RPC_RETRY_DELAY_MS).toBe(750);
  });

  it('retries transient JSON-RPC errors and succeeds on a later attempt', async () => {
    let attempts = 0;
    const fetchFn: typeof fetch = async () => {
      attempts++;
      const body = attempts < 3
        ? { jsonrpc: '2.0', id: 1, error: { code: -32603, message: 'temporary node error' } }
        : { jsonrpc: '2.0', id: 1, result: '0xb626' };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const client = createReadClient('https://rpc.example.test', fetchFn);
    await expect(client.getChainId()).resolves.toBe(46630);
    expect(attempts).toBe(3);
  }, 10_000);

  it('recognizes direct and nested request timeouts for the user message', () => {
    expect(isRpcTimeoutError(new Error('The request timed out'))).toBe(true);
    expect(isRpcTimeoutError(new Error('wrapped', { cause: Object.assign(new Error('deadline'), { name: 'TimeoutError' }) }))).toBe(true);
    expect(isRpcTimeoutError(Object.assign(new Error('HTTP request failed'), { status: 408 }))).toBe(true);
    expect(isRpcTimeoutError(new Error('invalid params'))).toBe(false);
  });

  it('rejects an RPC override that reports a different chain ID', () => {
    expect(() => assertRpcChainId(46630, 46630)).not.toThrow();
    expect(() => assertRpcChainId(46630, 4663)).toThrow('RPC reports chain ID 4663, not 46630.');
  });
});
