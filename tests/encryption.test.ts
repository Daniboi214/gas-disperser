import { describe, expect, it } from 'vitest';
import { decryptSeedPhrase, encryptSeedPhrase, PBKDF2_ITERATIONS } from '../src/lib/vault';

const phrase = 'test test test test test test test test test test test junk';
const password = 'A strong test password 2026!';

describe('local seed-phrase encryption', () => {
  it('uses the configured PBKDF2 work factor and AES-GCM round-trips the phrase', async () => {
    const encrypted = await encryptSeedPhrase(phrase, password);
    expect(encrypted.iterations).toBe(PBKDF2_ITERATIONS);
    expect(encrypted.iterations).toBe(600_000);
    expect(encrypted.cipher).toBe('AES-256-GCM');
    expect(encrypted.ciphertext).not.toContain(phrase);
    expect(await decryptSeedPhrase(encrypted, password)).toBe(phrase);
  }, 30_000);

  it('uses a fresh salt and IV, and rejects the wrong password', async () => {
    const first = await encryptSeedPhrase(phrase, password);
    const second = await encryptSeedPhrase(phrase, password);
    expect(first.salt).not.toBe(second.salt);
    expect(first.iv).not.toBe(second.iv);
    await expect(decryptSeedPhrase(first, 'incorrect password')).rejects.toThrow('Password is incorrect');
  }, 30_000);
});
