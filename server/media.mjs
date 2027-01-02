/**
 * NivasOS Media Upload & Showcase Image Helper
 * ---------------------------------------------------------------------------
 * Saves uploaded images (flat photos, building photos, meter photos,
 * resident facility inspection captures) to local disk (`data/uploads/`) and
 * generates S3-compatible object keys (`vault/<ownerId>/media/...`) so the
 * storage layer can seamlessly switch to AWS S3 later.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DATA_DIR = path.resolve(__dirname, '..', 'data');

const ALLOWED_MIME = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/svg+xml': '.svg'
};

export function getUploadsDir() {
  const dataDir = process.env.NIVAS_DATA_DIR
    ? path.resolve(process.env.NIVAS_DATA_DIR)
    : DEFAULT_DATA_DIR;
  const uploadsDir = path.join(dataDir, 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });
  return uploadsDir;
}

/**
 * Saves a base64 data-URL image into `data/uploads/` and returns its public
 * serving path (`/api/media/<filename>`) + S3-compatible key.
 */
export function saveImageDataUrl({ ownerId = 'shared', category = 'flat', dataUrl }) {
  const raw = String(dataUrl || '').trim();
  const match = raw.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
  if (!match) {
    throw new Error('Please upload a valid PNG, JPG, or WEBP image.');
  }
  const mime = match[1].toLowerCase();
  const ext = ALLOWED_MIME[mime];
  if (!ext) {
    throw new Error('Unsupported image format. Use JPG, PNG, or WEBP.');
  }

  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length > 3 * 1024 * 1024) {
    throw new Error('Image size must be under 3 MB.');
  }

  const safeOwner = String(ownerId).replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeCat = String(category).replace(/[^a-zA-Z0-9_-]/g, '_');
  const fileName = `${safeOwner}_${safeCat}_${crypto.randomBytes(5).toString('hex')}${ext}`;
  const fullPath = path.join(getUploadsDir(), fileName);
  fs.writeFileSync(fullPath, buffer);

  return {
    file_name: fileName,
    url: `/api/media/${fileName}`,
    s3_object_key: `vault/${safeOwner}/${safeCat}/${fileName}`,
    size_bytes: buffer.length
  };
}

/** Reads an uploaded file safely from `data/uploads/` (prevents path traversal). */
export function readUploadedMedia(fileName) {
  const cleanName = path.basename(String(fileName || ''));
  const uploadsDir = getUploadsDir();
  const fullPath = path.join(uploadsDir, cleanName);
  if (!fullPath.startsWith(uploadsDir) || !fs.existsSync(fullPath)) {
    return null;
  }
  const ext = path.extname(cleanName).toLowerCase();
  const mime = Object.entries(ALLOWED_MIME).find(([, e]) => e === ext)?.[0] || 'application/octet-stream';
  return { buffer: fs.readFileSync(fullPath), mime };
}

/**
 * Generates lightweight SVG photo previews for seeded demo properties so
 * buyers/residents immediately see clean visual property cards before uploading
 * real camera photos.
 */
export function makeDemoPhotoSvgDataUri(title, subtitle, accent = '#4f46e5', accent2 = '#059669') {
  const safeTitle = String(title || '').replace(/[<>&"]/g, '');
  const safeSub = String(subtitle || '').replace(/[<>&"]/g, '');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 380">
    <defs>
      <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${accent}"/>
        <stop offset="100%" stop-color="${accent2}"/>
      </linearGradient>
    </defs>
    <rect width="640" height="380" fill="url(#g)"/>
    <rect x="44" y="96" width="552" height="220" rx="18" fill="rgba(255,255,255,0.14)" stroke="rgba(255,255,255,0.35)" stroke-width="2"/>
    <path d="M120 260 V165 L185 125 L250 165 V260 Z" fill="rgba(255,255,255,0.22)" stroke="#fff" stroke-width="3"/>
    <rect x="165" y="205" width="40" height="55" rx="4" fill="#fff" opacity="0.85"/>
    <rect x="142" y="165" width="24" height="24" rx="3" fill="#fff" opacity="0.75"/>
    <rect x="204" y="165" width="24" height="24" rx="3" fill="#fff" opacity="0.75"/>
    <text x="285" y="185" fill="#ffffff" font-family="Segoe UI, Arial, sans-serif" font-size="28" font-weight="700">${safeTitle}</text>
    <text x="285" y="220" fill="rgba(255,255,255,0.9)" font-family="Segoe UI, Arial, sans-serif" font-size="18">${safeSub}</text>
    <text x="285" y="254" fill="rgba(255,255,255,0.8)" font-family="Segoe UI, Arial, sans-serif" font-size="14">Verified Property Listing • NivasOS</text>
  </svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}
