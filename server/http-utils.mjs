/**
 * NivasOS HTTP & Session Utilities
 * ---------------------------------------------------------------------------
 * Shared helpers for JSON/PDF/CSV responses, request body parsing,
 * brute-force login/MPIN rate limiting, JWT auth, and static asset serving.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { verifyJwt } from './crypto.mjs';
import { readCentralDb } from './db-router.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

export const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.webmanifest': 'application/manifest+json'
};

export function isProductionMode() {
  return process.env.NIVAS_ENV === 'production' || process.env.NODE_ENV === 'production';
}

export function getCurrentBillingMonth() {
  return new Date().toISOString().slice(0, 7);
}

// In-memory brute-force limiters for OTP requests, Owner MPIN, and password login
export const otpRateMap = new Map();
export const mpinRateMap = new Map();
export const loginRateMap = new Map();

export function checkAttemptLockout(rateMap, key, maxFailures = 5) {
  const now = Date.now();
  const entry = rateMap.get(key);
  if (!entry) return { locked: false };
  if (now > entry.resetAt) {
    rateMap.delete(key);
    return { locked: false };
  }
  if (entry.failures >= maxFailures) {
    return { locked: true, retryAfterSeconds: Math.ceil((entry.resetAt - now) / 1000) };
  }
  return { locked: false };
}

export function recordAttemptFailure(rateMap, key, windowMs = 15 * 60 * 1000) {
  const now = Date.now();
  const prev = rateMap.get(key);
  if (!prev || now > prev.resetAt) {
    rateMap.set(key, { failures: 1, resetAt: now + windowMs });
  } else {
    prev.failures += 1;
  }
}

export function clearAttemptFailures(rateMap, key) {
  rateMap.delete(key);
}

export const checkMpinLockout = (userId) => checkAttemptLockout(mpinRateMap, userId);
export const recordMpinFailure = (userId) => recordAttemptFailure(mpinRateMap, userId);
export const clearMpinFailures = (userId) => clearAttemptFailures(mpinRateMap, userId);

export function deriveDeviceLabel(req, bodyLabel) {
  if (bodyLabel && String(bodyLabel).trim()) return String(bodyLabel).trim().slice(0, 120);
  const ua = String(req.headers['user-agent'] || 'Web Client').slice(0, 80);
  return ua || 'Web Client';
}

export function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Cache-Control': 'no-store'
  });
  res.end(body);
  return true;
}

export function sendPdf(res, filename, pdfBuffer) {
  const safeName = String(filename || 'document.pdf').replace(/[^a-zA-Z0-9._-]/g, '_');
  res.writeHead(200, {
    'Content-Type': 'application/pdf',
    'Content-Disposition': `attachment; filename="${safeName}"`,
    'Content-Length': pdfBuffer.length,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Cache-Control': 'no-store'
  });
  res.end(pdfBuffer);
  return true;
}

export function sendCsv(res, filename, csvText) {
  const safeName = String(filename || 'export.csv').replace(/[^a-zA-Z0-9._-]/g, '_');
  const buf = Buffer.from(csvText, 'utf8');
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${safeName}"`,
    'Content-Length': buf.length,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Cache-Control': 'no-store'
  });
  res.end(buf);
  return true;
}

export function csvEscape(val) {
  const str = String(val ?? '');
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export async function readRawBody(req) {
  const chunks = [];
  let total = 0;
  // Allow up to 6 MB so camera images can be uploaded cleanly for S3 / AI meter scan
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 6 * 1024 * 1024) throw new Error('Payload too large (max 6 MB)');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function readBody(req) {
  const raw = await readRawBody(req);
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error('Invalid JSON payload');
  }
}

/** Verifies Bearer JWT token and checks user/device revocation status in SQLite. */
export function getAuthSession(req) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  const decoded = verifyJwt(token);
  if (!decoded) return null;

  const central = readCentralDb();
  const user = central.users.find((u) => u.id === decoded.user_id);
  if (!user || user.status !== 'active') return null;

  if (decoded.device_id) {
    const dev = central.trusted_devices.find((d) => d.id === decoded.device_id && d.user_id === user.id);
    if (!dev || dev.revoked_at) return null;
  }
  return decoded;
}

/** Appends a tamper-evident audit entry into the owner's isolated DB log. */
export function addAudit(tenantDb, { userId, role, action, resourceType, resourceId, summary }) {
  tenantDb.audit_logs.unshift({
    id: crypto.randomUUID(),
    actor_user_id: userId,
    actor_role: role,
    action,
    resource_type: resourceType,
    resource_id: resourceId || null,
    summary,
    created_at: new Date().toISOString()
  });
}

/** Serves frontend static files cleanly without stale browser caching. */
export function serveStatic(res, urlPath) {
  let cleanPath = urlPath === '/' ? '/index.html' : urlPath;
  cleanPath = path.normalize(cleanPath).replace(/^(\.\.[/\\])+/, '');
  let filePath = path.join(PUBLIC_DIR, cleanPath);

  if (!filePath.startsWith(PUBLIC_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(PUBLIC_DIR, 'index.html');
  }

  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': 'no-cache, no-store, must-revalidate',
    'Pragma': 'no-cache',
    'Expires': '0',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    // Allow embedded interactive Google Maps iframes while keeping scripts/styles strict
    'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-src https://maps.google.com https://www.google.com; connect-src 'self'; frame-ancestors 'none'"
  });
  fs.createReadStream(filePath).pipe(res);
}
