import type { Hex } from 'viem';

/** Stage boundary only. Stage 1 intentionally provides no transaction-sending implementation. */
export interface SendingPort {
  sendRawTransaction(chainId: number, serializedTransaction: Hex): Promise<Hex>;
}
