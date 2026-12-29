export type SweepPlan = { balance: bigint; estimatedFee: bigint; buffer: bigint; amount: bigint; skipped: boolean };

export function planSweep(balance: bigint, estimatedFee: bigint, bufferPercent = 25): SweepPlan {
  if (balance < 0n || estimatedFee < 0n || !Number.isInteger(bufferPercent) || bufferPercent < 0 || bufferPercent > 100) throw new Error('Invalid sweep estimate.');
  const buffer = (estimatedFee * BigInt(bufferPercent) + 99n) / 100n;
  const amount = balance > estimatedFee + buffer ? balance - estimatedFee - buffer : 0n;
  return { balance, estimatedFee, buffer, amount, skipped: amount === 0n };
}

export async function mapWithConcurrency<T, R>(items: readonly T[], concurrency: number, run: (item: T, index: number) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error('Concurrency must be a positive integer.');
  const results: PromiseSettledResult<R>[] = new Array(items.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      try { results[index] = { status: 'fulfilled', value: await run(items[index]!, index) }; }
      catch (reason) { results[index] = { status: 'rejected', reason }; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}
