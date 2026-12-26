import crypto from 'node:crypto';

const NONCE_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const AES_KEY_BYTES = 32;
const MIN_PEPPER_BYTES = 32;
const MIN_CIPHERTEXT_BYTES = 1 + NONCE_BYTES + AUTH_TAG_BYTES;

export type CryptoErrorCode =
  'INVALID_CONFIG' | 'INVALID_CIPHERTEXT' | 'UNKNOWN_KEY_VERSION' | 'DECRYPT_FAILED';

export class CryptoError extends Error {
  constructor(
    public readonly code: CryptoErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'CryptoError';
  }
}

export interface CryptoConfig {
  /** Mapping of key version (integer 1..255) -> base64 string or 32-byte Buffer */
  keys: Record<string, string | Buffer>;
  /** Active key version used for encryption and re-encryption */
  activeVersion: number | string;
  /** Secret pepper (>= 32 bytes) used for HMAC-SHA256 hashing */
  pepper: string | Buffer;
}

export interface CryptoService {
  readonly activeVersion: number;
  encryptField(plain: string): Buffer;
  decryptField(buf: Buffer): string;
  reencryptField(buf: Buffer): Buffer;
  hmacHash(normalized: string): Buffer;
  verifyHmacHash(normalized: string, expected: Buffer): boolean;
}

function parseVersion(raw: number | string, label: string): number {
  const num = typeof raw === 'number' ? raw : Number.parseInt(raw.trim(), 10);
  if (!Number.isInteger(num) || num < 1 || num > 255) {
    throw new CryptoError('INVALID_CONFIG', `${label} must be an integer between 1 and 255`);
  }
  return num;
}

function decodeAesKey(raw: string | Buffer, version: number): Buffer {
  const buf = Buffer.isBuffer(raw) ? Buffer.from(raw) : Buffer.from(raw, 'base64');
  if (buf.length !== AES_KEY_BYTES) {
    throw new CryptoError(
      'INVALID_CONFIG',
      `Encryption key for version ${version} must be exactly ${AES_KEY_BYTES} bytes`,
    );
  }
  return buf;
}

/**
 * Creates a pure, injectable AES-256-GCM + HMAC-SHA256 crypto service.
 * Never includes secret material or plaintext in error messages.
 */
export function createCrypto(config: CryptoConfig): CryptoService {
  const keyEntries = Object.entries(config.keys ?? {});
  if (keyEntries.length === 0) {
    throw new CryptoError('INVALID_CONFIG', 'At least one encryption key must be configured');
  }

  const keyMap = new Map<number, Buffer>();
  for (const [verStr, rawKey] of keyEntries) {
    const ver = parseVersion(verStr, `Key version "${verStr}"`);
    keyMap.set(ver, decodeAesKey(rawKey, ver));
  }

  const activeVersion = parseVersion(config.activeVersion, 'activeVersion');
  const activeKey = keyMap.get(activeVersion);
  if (!activeKey) {
    throw new CryptoError(
      'INVALID_CONFIG',
      `Active encryption key version ${activeVersion} is not present in keys`,
    );
  }

  const pepperBuf = Buffer.isBuffer(config.pepper)
    ? Buffer.from(config.pepper)
    : Buffer.from(config.pepper ?? '', 'utf8');
  if (pepperBuf.length < MIN_PEPPER_BYTES) {
    throw new CryptoError(
      'INVALID_CONFIG',
      `PHONE_HASH_PEPPER must be at least ${MIN_PEPPER_BYTES} bytes`,
    );
  }

  function encryptField(plain: string): Buffer {
    const nonce = crypto.randomBytes(NONCE_BYTES);
    const versionBuf = Buffer.from([activeVersion]);
    const cipher = crypto.createCipheriv('aes-256-gcm', activeKey as Buffer, nonce, {
      authTagLength: AUTH_TAG_BYTES,
    });
    cipher.setAAD(versionBuf);
    const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return Buffer.concat([versionBuf, nonce, encrypted, authTag]);
  }

  function decryptField(buf: Buffer): string {
    if (!Buffer.isBuffer(buf) || buf.length < MIN_CIPHERTEXT_BYTES) {
      throw new CryptoError('INVALID_CIPHERTEXT', 'Ciphertext buffer is invalid or too short');
    }
    const version = buf[0] as number;
    const key = keyMap.get(version);
    if (!key) {
      throw new CryptoError('UNKNOWN_KEY_VERSION', `Unknown encryption key version ${version}`);
    }

    const versionBuf = buf.subarray(0, 1);
    const nonce = buf.subarray(1, 1 + NONCE_BYTES);
    const ciphertext = buf.subarray(1 + NONCE_BYTES, buf.length - AUTH_TAG_BYTES);
    const authTag = buf.subarray(buf.length - AUTH_TAG_BYTES);
    if (authTag.length !== AUTH_TAG_BYTES) {
      throw new CryptoError('INVALID_CIPHERTEXT', 'Invalid auth tag length');
    }

    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce, {
        authTagLength: AUTH_TAG_BYTES,
      });
      decipher.setAAD(versionBuf);
      decipher.setAuthTag(authTag);
      const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      return decrypted.toString('utf8');
    } catch {
      throw new CryptoError('DECRYPT_FAILED', 'Failed to decrypt ciphertext');
    }
  }

  function reencryptField(buf: Buffer): Buffer {
    const plain = decryptField(buf);
    return encryptField(plain);
  }

  function hmacHash(normalized: string): Buffer {
    return crypto.createHmac('sha256', pepperBuf).update(normalized, 'utf8').digest();
  }

  function verifyHmacHash(normalized: string, expected: Buffer): boolean {
    if (!Buffer.isBuffer(expected) || expected.length !== 32) {
      return false;
    }
    const actual = hmacHash(normalized);
    return crypto.timingSafeEqual(actual, expected);
  }

  return {
    activeVersion,
    encryptField,
    decryptField,
    reencryptField,
    hmacHash,
    verifyHmacHash,
  };
}

export function createCryptoFromEnv(env: NodeJS.ProcessEnv = process.env): CryptoService {
  const rawKeys = env['DATA_ENCRYPTION_KEYS'];
  const activeVersion = env['DATA_ENCRYPTION_ACTIVE_VERSION'];
  const pepper = env['PHONE_HASH_PEPPER'];

  if (!rawKeys || rawKeys.trim().length === 0) {
    throw new CryptoError('INVALID_CONFIG', 'Missing required env DATA_ENCRYPTION_KEYS');
  }
  if (!activeVersion || activeVersion.trim().length === 0) {
    throw new CryptoError('INVALID_CONFIG', 'Missing required env DATA_ENCRYPTION_ACTIVE_VERSION');
  }
  if (!pepper || pepper.length === 0) {
    throw new CryptoError('INVALID_CONFIG', 'Missing required env PHONE_HASH_PEPPER');
  }

  let parsedKeys: unknown;
  try {
    parsedKeys = JSON.parse(rawKeys);
  } catch {
    throw new CryptoError('INVALID_CONFIG', 'DATA_ENCRYPTION_KEYS must be valid JSON');
  }

  if (typeof parsedKeys !== 'object' || parsedKeys === null || Array.isArray(parsedKeys)) {
    throw new CryptoError('INVALID_CONFIG', 'DATA_ENCRYPTION_KEYS must be a JSON object');
  }

  const keys: Record<string, string> = {};
  for (const [ver, val] of Object.entries(parsedKeys as Record<string, unknown>)) {
    if (typeof val !== 'string' || val.length === 0) {
      throw new CryptoError(
        'INVALID_CONFIG',
        `DATA_ENCRYPTION_KEYS entry "${ver}" must be a non-empty base64 string`,
      );
    }
    keys[ver] = val;
  }

  return createCrypto({ keys, activeVersion, pepper });
}

let defaultCryptoInstance: CryptoService | null = null;

function getDefaultCrypto(): CryptoService {
  if (!defaultCryptoInstance) {
    defaultCryptoInstance = createCryptoFromEnv(process.env);
  }
  return defaultCryptoInstance;
}

/** Resets the cached default env-based crypto instance (for tests). */
export function resetDefaultCrypto(): void {
  defaultCryptoInstance = null;
}

export function encryptField(plain: string): Buffer {
  return getDefaultCrypto().encryptField(plain);
}

export function decryptField(buf: Buffer): string {
  return getDefaultCrypto().decryptField(buf);
}

export function reencryptField(buf: Buffer): Buffer {
  return getDefaultCrypto().reencryptField(buf);
}

export function hmacHash(normalized: string): Buffer {
  return getDefaultCrypto().hmacHash(normalized);
}

export function verifyHmacHash(normalized: string, expected: Buffer): boolean {
  return getDefaultCrypto().verifyHmacHash(normalized, expected);
}

export function sha256Hex(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

export function constantTimeEqual(a: Buffer | string, b: Buffer | string): boolean {
  const bufA = Buffer.isBuffer(a) ? a : Buffer.from(a, 'utf8');
  const bufB = Buffer.isBuffer(b) ? b : Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}
