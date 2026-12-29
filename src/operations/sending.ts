import type { Address, Hex } from 'viem';

export type SendRequest = { to: Address; data: Hex; value: bigint; gas: bigint; maxFeePerGas: bigint; maxPriorityFeePerGas: bigint; nonce: number };
export interface SigningPort { address: Address; send(request: SendRequest): Promise<Hex> }

/** Sending boundary: only accepts a prepared transaction and an already-created local signer. */
export async function sendPreparedTransaction(signer: SigningPort, request: SendRequest): Promise<Hex> {
  if (signer.address.toLowerCase() === request.to.toLowerCase()) throw new Error('Refusing to send a transaction to the sender address.');
  return signer.send(request);
}
