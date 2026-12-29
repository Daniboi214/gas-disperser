import type { Address, Hex } from 'viem';

/** Stage boundary only. Stage 1 intentionally provides no signing implementation. */
export interface SigningPort {
  signDigest(account: Address, digest: Hex): Promise<Hex>;
}
