export {
  constantTimeEqual,
  createCrypto,
  createCryptoFromEnv,
  CryptoError,
  decryptField,
  encryptField,
  hmacHash,
  reencryptField,
  resetDefaultCrypto,
  sha256Hex,
  verifyHmacHash,
  type CryptoConfig,
  type CryptoErrorCode,
  type CryptoService,
} from './crypto';

export {
  isVietnamMobile,
  normalizeEmail,
  normalizePhoneVN,
  phoneLast4,
  VN_MOBILE_PREFIXES,
} from './normalize';

export {
  MASK_EMAIL,
  MASK_ID_NUMBER,
  MASK_PHONE,
  maskPii,
  pinoRedactConfig,
  redactObject,
} from './pii';

export {
  extractAreasM2,
  extractMoneyVnd,
  formatAreaM2,
  formatVndWords,
  matchesAny,
} from './vn-format';

export {
  cosineSimilarity,
  FakeEmbeddingProvider,
  type FakeEmbeddingOptions,
} from './testing/fake-embedding';
