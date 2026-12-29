export const VAULT_STORAGE_KEY = 'fieldkey.encrypted.v1';
export const PBKDF2_ITERATIONS = 600_000;
const AAD = new TextEncoder().encode('fieldkey:v1:seed-phrase');

export interface EncryptedVault {
  version: 1;
  kdf: 'PBKDF2-HMAC-SHA-256';
  iterations: number;
  cipher: 'AES-256-GCM';
  salt: string;
  iv: string;
  ciphertext: string;
}

function bufferSource(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return copy.buffer;
}

function wipeBuffer(buffer: ArrayBuffer): void { new Uint8Array(buffer).fill(0); }
function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function deriveKey(password: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const passwordBytes = new TextEncoder().encode(password.normalize('NFKC'));
  const passwordBuffer = bufferSource(passwordBytes);
  const saltBuffer = bufferSource(salt);
  try {
    const material = await crypto.subtle.importKey('raw', passwordBuffer, 'PBKDF2', false, ['deriveKey']);
    return await crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: saltBuffer, iterations, hash: 'SHA-256' },
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
  } finally {
    passwordBytes.fill(0);
    wipeBuffer(passwordBuffer);
    wipeBuffer(saltBuffer);
  }
}

export async function encryptSeedPhrase(seedPhrase: string, password: string): Promise<EncryptedVault> {
  if (!seedPhrase.trim()) throw new Error('Seed phrase is required.');
  if (password.length < 12) throw new Error('Use a password with at least 12 characters.');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(seedPhrase.normalize('NFKD').trim().replace(/\s+/g, ' '));
  const plaintextBuffer = bufferSource(plaintext);
  const ivBuffer = bufferSource(iv);
  const aadBuffer = bufferSource(AAD);
  try {
    const key = await deriveKey(password, salt, PBKDF2_ITERATIONS);
    const ciphertext = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: ivBuffer, additionalData: aadBuffer, tagLength: 128 }, key, plaintextBuffer,
    );
    return {
      version: 1,
      kdf: 'PBKDF2-HMAC-SHA-256',
      iterations: PBKDF2_ITERATIONS,
      cipher: 'AES-256-GCM',
      salt: toBase64(salt),
      iv: toBase64(iv),
      ciphertext: toBase64(new Uint8Array(ciphertext)),
    };
  } finally {
    plaintext.fill(0);
    wipeBuffer(plaintextBuffer);
    wipeBuffer(ivBuffer);
    wipeBuffer(aadBuffer);
    salt.fill(0);
    iv.fill(0);
  }
}

export async function decryptSeedPhrase(vault: EncryptedVault, password: string): Promise<string> {
  if (vault.version !== 1 || vault.kdf !== 'PBKDF2-HMAC-SHA-256' || vault.cipher !== 'AES-256-GCM') {
    throw new Error('Unsupported encrypted wallet format.');
  }
  if (!Number.isInteger(vault.iterations) || vault.iterations < PBKDF2_ITERATIONS || vault.iterations > 2_000_000 || vault.ciphertext.length > 2_048) {
    throw new Error('Invalid encrypted wallet settings.');
  }
  let salt: Uint8Array | undefined;
  let iv: Uint8Array | undefined;
  let ciphertext: Uint8Array | undefined;
  let plaintext: ArrayBuffer | undefined;
  let ivBuffer: ArrayBuffer | undefined;
  let aadBuffer: ArrayBuffer | undefined;
  let ciphertextBuffer: ArrayBuffer | undefined;
  try {
    salt = fromBase64(vault.salt);
    iv = fromBase64(vault.iv);
    if (salt.length !== 16 || iv.length !== 12) throw new Error('Invalid encrypted wallet data.');
    ciphertext = fromBase64(vault.ciphertext);
    const key = await deriveKey(password, salt, vault.iterations);
    ivBuffer = bufferSource(iv);
    aadBuffer = bufferSource(AAD);
    ciphertextBuffer = bufferSource(ciphertext);
    plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: ivBuffer, additionalData: aadBuffer, tagLength: 128 }, key, ciphertextBuffer,
    );
    return new TextDecoder().decode(plaintext);
  } catch {
    throw new Error('Password is incorrect or the encrypted wallet is damaged.');
  } finally {
    salt?.fill(0);
    iv?.fill(0);
    ciphertext?.fill(0);
    if (ivBuffer) wipeBuffer(ivBuffer);
    if (aadBuffer) wipeBuffer(aadBuffer);
    if (ciphertextBuffer) wipeBuffer(ciphertextBuffer);
    if (plaintext) wipeBuffer(plaintext);
  }
}

export function parseEncryptedVault(serialized: string): EncryptedVault {
  const value: unknown = JSON.parse(serialized);
  if (!value || typeof value !== 'object') throw new Error('Invalid encrypted wallet data.');
  const candidate = value as Partial<EncryptedVault>;
  if (candidate.version !== 1 || candidate.kdf !== 'PBKDF2-HMAC-SHA-256' || candidate.cipher !== 'AES-256-GCM' ||
      typeof candidate.iterations !== 'number' || typeof candidate.salt !== 'string' || typeof candidate.iv !== 'string' || typeof candidate.ciphertext !== 'string') {
    throw new Error('Invalid encrypted wallet data.');
  }
  return candidate as EncryptedVault;
}
