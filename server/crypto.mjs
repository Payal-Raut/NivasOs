import './env.mjs';
import crypto from 'node:crypto';

// Process-scoped fallback secrets for local dev; in production inject via KMS / Secrets Manager
const DEV_FALLBACKS = {
  master: 'nivas-local-dev-kms-key-replace-in-prod-2026',
  hmac: 'nivas-local-dev-hmac-key-replace-in-prod-2026',
  jwt: 'nivas-local-dev-jwt-secret-replace-in-prod-2026',
  webhook: 'nivas-local-dev-webhook-secret-2026'
};

export function hasDefaultDevSecrets() {
  return (
    !process.env.NIVAS_MASTER_KEY ||
    !process.env.NIVAS_HMAC_KEY ||
    !process.env.NIVAS_JWT_SECRET ||
    !process.env.NIVAS_WEBHOOK_SECRET
  );
}

const MASTER_KEY = crypto
  .createHash('sha256')
  .update(process.env.NIVAS_MASTER_KEY || DEV_FALLBACKS.master)
  .digest();

const HMAC_KEY = crypto
  .createHash('sha256')
  .update(process.env.NIVAS_HMAC_KEY || DEV_FALLBACKS.hmac)
  .digest();

const JWT_SECRET = process.env.NIVAS_JWT_SECRET || DEV_FALLBACKS.jwt;
const WEBHOOK_SECRET = process.env.NIVAS_WEBHOOK_SECRET || DEV_FALLBACKS.webhook;

export function signWebhookPayload(rawPayload) {
  return crypto
    .createHmac('sha256', WEBHOOK_SECRET)
    .update(String(rawPayload))
    .digest('hex');
}

export function verifyWebhookSignature(rawPayload, signatureHeader) {
  if (!signatureHeader || typeof signatureHeader !== 'string') return false;
  const expected = signWebhookPayload(rawPayload);
  const sigBuf = Buffer.from(signatureHeader.trim());
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length) return false;
  return crypto.timingSafeEqual(sigBuf, expBuf);
}

export function hmacBlindIndex(value) {
  return crypto.createHmac('sha256', HMAC_KEY).update(String(value).trim()).digest('hex');
}

export function encryptField(plaintext) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', MASTER_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}.${tag.toString('base64')}.${encrypted.toString('base64')}`;
}

export function decryptField(payload) {
  if (!payload || typeof payload !== 'string' || !payload.includes('.')) return '';
  const [ivB64, tagB64, dataB64] = payload.split('.');
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    MASTER_KEY,
    Buffer.from(ivB64, 'base64')
  );
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, 'base64')),
    decipher.final()
  ]);
  return decrypted.toString('utf8');
}

export function hashSecret(secret) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(secret), salt, 32).toString('hex');
  return `${salt}:${derived}`;
}

export function verifySecret(secret, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, originalHex] = storedHash.split(':');
  const derived = crypto.scryptSync(String(secret), salt, 32);
  const original = Buffer.from(originalHex, 'hex');
  if (derived.length !== original.length) return false;
  return crypto.timingSafeEqual(derived, original);
}

export function sha256Hex(objOrString) {
  const input = typeof objOrString === 'string' ? objOrString : JSON.stringify(objOrString);
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function maskPhone(phone) {
  const digits = String(phone).replace(/\D/g, '');
  const tail = digits.slice(-4);
  return `+91 ••••••${tail}`;
}

export function maskDocNumber(docType, rawNumber) {
  const clean = String(rawNumber).replace(/\s+/g, '');
  if (docType === 'aadhaar' && clean.length >= 4) {
    return `XXXX-XXXX-${clean.slice(-4)}`;
  }
  if (clean.length >= 4) {
    return `${'*'.repeat(Math.max(4, clean.length - 4))}${clean.slice(-4)}`;
  }
  return 'XXXX';
}

function base64UrlEncode(input) {
  return Buffer.from(input).toString('base64url');
}

export function signJwt(payload, expiresInSeconds = 3600 * 12) {
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const now = Math.floor(Date.now() / 1000);
  const body = base64UrlEncode(JSON.stringify({ ...payload, iat: now, exp: now + expiresInSeconds }));
  const signature = crypto
    .createHmac('sha256', JWT_SECRET)
    .update(`${header}.${body}`)
    .digest('base64url');
  return `${header}.${body}.${signature}`;
}

export function verifyJwt(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  const expected = crypto
    .createHmac('sha256', JWT_SECRET)
    .update(`${header}.${body}`)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const decoded = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (decoded.exp && decoded.exp < Math.floor(Date.now() / 1000)) return null;
    return decoded;
  } catch {
    return null;
  }
}
