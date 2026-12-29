import { mnemonicToAccount } from 'viem/accounts';
import { createWalletClient, custom, type Address, type Hex } from 'viem';

/** Creates a short lived local signer. The seed is never persisted or logged here. */
export function createLocalSigner(mnemonic: string, chainId: number, rpcUrl: string, addressIndex = 0) {
  const account = mnemonicToAccount(mnemonic, { accountIndex: 0, addressIndex });
  const provider = {
    request: async ({ method, params }: { method: string; params?: unknown[] }) => {
      const response = await fetch(rpcUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: params ?? [] }) });
      const payload = await response.json() as { result?: unknown; error?: { message?: string } };
      if (!response.ok || payload.error) throw new Error(payload.error?.message ?? 'RPC request failed.');
      return payload.result;
    },
  };
  const client = createWalletClient({ account, transport: custom(provider), chain: { id: chainId, name: `Chain ${chainId}`, nativeCurrency: { name: 'Native', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [rpcUrl] } } } });
  return { address: account.address as Address, send: (request: { to: Address; data: Hex; value: bigint; gas: bigint; maxFeePerGas: bigint; maxPriorityFeePerGas: bigint; nonce: number }) => client.sendTransaction({ account, ...request }) };
}
